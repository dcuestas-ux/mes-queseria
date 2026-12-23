-- Versión 17: registrar precios nuevos sin cambiar lo ya calculado (F-18). Cada cifra en plata usa el precio que regía
-- cuando pasó lo que se valora. Para que eso se sostenga, desde el MES un precio solo se AGREGA: lo registra Costos, y
-- la fecha y el número de versión los pone la base (nadie puede registrar un precio con fecha atrasada).
ALTER TABLE mes.tarifa ADD COLUMN persona int REFERENCES mes.persona;

CREATE FUNCTION mes.regla_tarifa() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE anterior mes.tarifa%ROWTYPE;
BEGIN
    IF current_user <> 'mes_app' THEN RETURN NEW; END IF;       -- las migraciones registran los de arranque
    IF NEW.persona IS NULL OR NOT mes.tiene_rol(NEW.persona, 'CO') THEN
        RAISE EXCEPTION 'Los precios los registra Costos';
    END IF;
    PERFORM pg_advisory_xact_lock(7316002);
    SELECT * INTO anterior FROM mes.tarifa WHERE concepto = NEW.concepto ORDER BY version DESC LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'Ese concepto no existe: desde el MES solo se registran precios nuevos de los que ya hay'; END IF;
    IF NEW.valor <= 0 OR (anterior.unidad LIKE 'fracción%' AND NEW.valor >= 1) THEN RAISE EXCEPTION 'Ese valor no es posible para ese precio'; END IF;
    IF length(trim(NEW.fuente)) < 5 THEN RAISE EXCEPTION 'Di de dónde sale ese precio (al menos 5 letras)'; END IF;
    NEW.version := anterior.version + 1;
    NEW.unidad := anterior.unidad;
    NEW.registrada := now();
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.tarifa FOR EACH ROW EXECUTE FUNCTION mes.regla_tarifa();

INSERT INTO mes.esquema_version (version) VALUES (17);
