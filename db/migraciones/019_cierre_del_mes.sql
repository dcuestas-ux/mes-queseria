-- Versión 19: cerrar el mes. El informe se calcula cada vez que se pide, y una decisión posterior de Calidad cambia
-- sus cifras: lo que se firmó podría no volver a salir igual. Al cerrar, el MES guarda el PDF y los archivos de ese
-- momento. No se cambian ni se borran: si algo estaba mal, se cierra OTRA versión diciendo por qué.
CREATE TABLE mes.cierre_mes (
    mes         text NOT NULL CHECK (mes ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
    version     int NOT NULL CHECK (version > 0),
    en          timestamptz NOT NULL DEFAULT now(),
    persona     int NOT NULL REFERENCES mes.persona,
    observacion text,
    ensayo      boolean NOT NULL DEFAULT false,          -- el mes no había terminado: solo en la base de pruebas
    huella      text NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
    cifras      jsonb NOT NULL CHECK (jsonb_typeof(cifras) = 'object'),
    pendientes  jsonb NOT NULL CHECK (jsonb_typeof(pendientes) = 'array'),
    pdf         bytea NOT NULL CHECK (substring(pdf FROM 1 FOR 5) = '\x255044462d'::bytea),      -- empieza por %PDF-
    archivos    jsonb NOT NULL CHECK (jsonb_typeof(archivos) = 'object'),
    PRIMARY KEY (mes, version)
);

CREATE FUNCTION mes.regla_cierre() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
    mes_de_hoy text := to_char(now() AT TIME ZONE 'America/Bogota', 'YYYY-MM');
    anterior int;
BEGIN
    IF NOT (mes.tiene_rol(NEW.persona, 'JQ') OR mes.tiene_rol(NEW.persona, 'GE')) THEN
        RAISE EXCEPTION 'El mes lo cierra el jefe de quesería o la gerencia';
    END IF;
    IF NEW.mes > mes_de_hoy THEN RAISE EXCEPTION 'Ese mes todavía no ha empezado'; END IF;
    IF NEW.mes = mes_de_hoy AND (SELECT nombre FROM mes.entorno) IS DISTINCT FROM 'pruebas' THEN
        RAISE EXCEPTION 'El mes no ha terminado: se puede cerrar desde el primer día del mes siguiente';
    END IF;
    NEW.ensayo := NEW.mes = mes_de_hoy;
    PERFORM pg_advisory_xact_lock(7316003);
    SELECT coalesce(max(c.version), 0) INTO anterior FROM mes.cierre_mes c WHERE c.mes = NEW.mes;
    IF NEW.version <> anterior + 1 THEN RAISE EXCEPTION 'Alguien cerró ese mes mientras tanto: revisa de nuevo'; END IF;
    IF length(trim(coalesce(NEW.observacion, ''))) < 10 THEN
        IF NEW.version > 1 THEN RAISE EXCEPTION 'Para volver a cerrar un mes escribe por qué (al menos 10 letras)'; END IF;
        IF jsonb_array_length(NEW.pendientes) > 0 THEN
            RAISE EXCEPTION 'Quedan cosas sin resolver: escribe por qué se cierra así (al menos 10 letras)';
        END IF;
    END IF;
    NEW.en := now();
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.cierre_mes FOR EACH ROW EXECUTE FUNCTION mes.regla_cierre();
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.cierre_mes FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.cierre_mes FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

GRANT SELECT, INSERT ON mes.cierre_mes TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (19);
