-- Versión 13: las acciones que salen de la reunión diaria (F-29: «sale una acción con responsable»). Una acción no se
-- cambia ni se borra: se cierra como hecha o como descartada, con quién y cuándo.
CREATE TABLE mes.accion (
    num         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    dia         date NOT NULL,                      -- el día que se revisó cuando salió la acción
    texto       text NOT NULL CHECK (length(trim(texto)) >= 5 AND length(texto) <= 300),
    responsable int NOT NULL REFERENCES mes.persona,
    para        date NOT NULL,
    creada_por  int NOT NULL REFERENCES mes.persona,
    en          timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mes.accion_cierre (
    accion    bigint PRIMARY KEY REFERENCES mes.accion,
    resultado text NOT NULL CHECK (resultado IN ('HECHA', 'DESCARTADA')),
    nota      text CHECK (length(nota) <= 300),
    persona   int NOT NULL REFERENCES mes.persona,
    en        timestamptz NOT NULL DEFAULT now(),
    CHECK (resultado <> 'DESCARTADA' OR length(trim(coalesce(nota, ''))) >= 5)
);

CREATE FUNCTION mes.regla_accion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT (mes.tiene_rol(NEW.creada_por, 'JQ') OR mes.tiene_rol(NEW.creada_por, 'CA') OR mes.tiene_rol(NEW.creada_por, 'MT')) THEN
        RAISE EXCEPTION 'Las acciones las anotan la jefatura de quesería, Calidad o Mantenimiento';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM mes.persona WHERE id = NEW.responsable AND activo) THEN
        RAISE EXCEPTION 'La persona responsable no está activa';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.accion FOR EACH ROW EXECUTE FUNCTION mes.regla_accion();

CREATE FUNCTION mes.regla_accion_cierre() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT (mes.tiene_rol(NEW.persona, 'JQ') OR EXISTS (SELECT 1 FROM mes.accion a WHERE a.num = NEW.accion AND a.responsable = NEW.persona)) THEN
        RAISE EXCEPTION 'Una acción la cierra quien responde por ella o la jefatura de quesería';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.accion_cierre FOR EACH ROW EXECUTE FUNCTION mes.regla_accion_cierre();

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['accion', 'accion_cierre'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
    END LOOP;
END $$;
GRANT SELECT, INSERT ON mes.accion, mes.accion_cierre TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (13);
