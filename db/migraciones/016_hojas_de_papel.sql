-- Versión 16: pasar al MES lo que se anotó en papel mientras no se pudo registrar (N-13). La marca la pone la base:
-- mientras una transacción dice qué hoja está pasando (mes.hoja_papel), cada registro nuevo queda señalado, con quién
-- lo pasó y cuándo. Nada de esto se puede cambiar ni borrar.
CREATE TABLE mes.hoja_papel (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    numero      text NOT NULL UNIQUE CHECK (length(trim(numero)) BETWEEN 1 AND 30),     -- el del formato numerado
    motivo      text NOT NULL CHECK (motivo IN ('MES_APAGADO', 'SIN_RED', 'SIN_EQUIPO', 'OTRO')),
    detalle     text CHECK (length(detalle) <= 300),
    escrita_por text NOT NULL CHECK (length(trim(escrita_por)) BETWEEN 3 AND 80),       -- quién la llenó a mano
    abierta_por int NOT NULL REFERENCES mes.persona,                                    -- quién empezó a pasarla
    en          timestamptz NOT NULL DEFAULT now(),
    CHECK (motivo <> 'OTRO' OR length(trim(coalesce(detalle, ''))) >= 5)
);

CREATE TABLE mes.dato_en_papel (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    hoja      bigint NOT NULL REFERENCES mes.hoja_papel,
    anotacion bigint NOT NULL,             -- lo que se guardó de una sola vez comparte este número
    accion    text NOT NULL,               -- qué se estaba anotando
    tabla     text NOT NULL,
    registro  text NOT NULL,               -- su número o su código en esa tabla
    unidad    text,                        -- el lote o la partida a la que le toca, si es de alguno
    equipo    text,
    ocurrido  timestamptz NOT NULL,        -- la hora que dice la hoja
    persona   int NOT NULL REFERENCES mes.persona,
    cargado   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON mes.dato_en_papel (hoja, anotacion);
CREATE INDEX ON mes.dato_en_papel (unidad);

-- SECURITY DEFINER: la marca la escribe la base; el usuario del MES solo puede leerla
CREATE FUNCTION mes.marcar_papel() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
    h text := nullif(current_setting('mes.hoja_papel', true), '');
    d jsonb;
BEGIN
    IF h IS NULL THEN RETURN NEW; END IF;
    d := to_jsonb(NEW);
    INSERT INTO mes.dato_en_papel (hoja, anotacion, accion, tabla, registro, unidad, equipo, ocurrido, persona)
    VALUES (h::bigint, txid_current(), current_setting('mes.accion_papel'), TG_TABLE_NAME, coalesce(d ->> 'num', d ->> 'id', d ->> 'unidad'),
        CASE TG_TABLE_NAME WHEN 'unidad' THEN d ->> 'id' WHEN 'genealogia' THEN d ->> 'hacia' ELSE d ->> 'unidad' END,
        CASE WHEN TG_TABLE_NAME = 'carga_silo' THEN d ->> 'silo' ELSE d ->> 'equipo' END,
        coalesce(d ->> 'fin', d ->> 'en', d ->> 'creada_en', d ->> 'hecha_en', d ->> 'inicio')::timestamptz,
        current_setting('mes.persona_papel')::int);
    RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION mes.marcar_papel() FROM PUBLIC;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['unidad', 'genealogia', 'lote_fase', 'lectura', 'limpieza', 'receta_control', 'carga_silo', 'ubicacion', 'despacho', 'verificacion'] LOOP
        EXECUTE format('CREATE TRIGGER marca_papel AFTER INSERT ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.marcar_papel()', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['hoja_papel', 'dato_en_papel'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
    END LOOP;
END $$;
GRANT SELECT, INSERT ON mes.hoja_papel TO mes_app;
GRANT SELECT ON mes.dato_en_papel TO mes_app;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('papel_carga_max_h', 1, 24, 'Lo escrito en papel se pasa al MES en este plazo (N-13). Pasado el plazo se carga igual y queda señalado como tarde.');

INSERT INTO mes.esquema_version (version) VALUES (16);
