-- Versión 14: aprobar el turno (F-19) sabiendo QUÉ versión se aprobó, y los avisos que el MES manda a cada rol.

-- Cada aprobación guarda la huella del informe que se aprobó. Si después llega otra versión, esa nueva se aprueba aparte.
-- Hasta aquí ningún programa escribía en esta tabla.
ALTER TABLE mes.aprobacion_turno DROP CONSTRAINT aprobacion_turno_pkey;
ALTER TABLE mes.aprobacion_turno ADD COLUMN num bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY;
ALTER TABLE mes.aprobacion_turno ADD COLUMN huella text NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$');
ALTER TABLE mes.aprobacion_turno ADD CONSTRAINT aprobacion_una_por_version UNIQUE (turno, huella);

CREATE OR REPLACE FUNCTION mes.regla_aprobacion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE r jsonb; h text;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT contenido, huella INTO r, h FROM mes.mensaje_vigente WHERE tipo = 'registro_turno' AND id = NEW.turno;
    IF r IS NULL THEN RAISE EXCEPTION 'No hay registro del turno %', NEW.turno; END IF;
    IF r ->> 'datos_turno_completos' = 'false' THEN
        RAISE EXCEPTION 'El turno % es provisional: faltan datos', NEW.turno;
    END IF;
    IF r ->> 'datos_de_ensayo' = 'true' THEN RAISE EXCEPTION 'El turno % es un ensayo: no se aprueba', NEW.turno; END IF;
    IF NOT mes.tiene_rol(NEW.persona, 'JQ') THEN RAISE EXCEPTION 'Solo el jefe de quesería aprueba el turno'; END IF;
    IF NEW.huella IS DISTINCT FROM h THEN RAISE EXCEPTION 'La versión que se quiere aprobar ya no es la vigente'; END IF;
    RETURN NEW;
END $$;

-- Un aviso es un pedido a un rol. NO se guarda si se atendió: eso se calcula de lo que de verdad pasó.
CREATE TABLE mes.aviso (
    num      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tipo     text NOT NULL CHECK (tipo IN ('APROBAR_TURNO', 'DECIDIR_RETENIDOS')),
    para_rol text NOT NULL REFERENCES mes.rol,
    asunto   text NOT NULL CHECK (length(asunto) BETWEEN 5 AND 200),
    texto    text NOT NULL CHECK (length(texto) BETWEEN 5 AND 6000),
    simulado boolean NOT NULL,
    en       timestamptz NOT NULL DEFAULT now()
);
-- sobre qué es cada aviso: un turno, o una decisión de retención. La clave impide avisar dos veces lo mismo.
CREATE TABLE mes.aviso_ref (
    aviso bigint NOT NULL REFERENCES mes.aviso,
    tipo  text NOT NULL CHECK (tipo IN ('TURNO', 'RETENCION')),
    ref   text NOT NULL CHECK (length(ref) BETWEEN 1 AND 60),
    PRIMARY KEY (tipo, ref)
);
CREATE INDEX ON mes.aviso_ref (aviso);
-- qué pasó con cada intento de entrega: la copia en la bandeja y, si el envío está encendido, el correo
CREATE TABLE mes.aviso_salida (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    aviso     bigint NOT NULL REFERENCES mes.aviso,
    canal     text NOT NULL CHECK (canal IN ('BANDEJA', 'CORREO')),
    resultado text NOT NULL CHECK (resultado IN ('GUARDADO', 'ENVIADO', 'FALLIDO')),
    detalle   text CHECK (length(detalle) <= 300),
    en        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON mes.aviso_salida (aviso);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['aviso', 'aviso_ref', 'aviso_salida'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
    END LOOP;
END $$;
CREATE TRIGGER sin_simulados BEFORE INSERT ON mes.aviso FOR EACH ROW EXECUTE FUNCTION mes.sin_simulados();
GRANT SELECT, INSERT ON mes.aviso, mes.aviso_ref, mes.aviso_salida TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (14);
