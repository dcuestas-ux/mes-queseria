-- Versión 2. Encontrado al probar la pantalla en el navegador: la regla «cada causa admite solo sus destinos» no bastaba.
-- En un lote destruido se podía registrar «reproceso», y a un lote devuelto se le podía poner la causa «bajo peso»
-- para reprocesarlo. Los destinos que devuelven el producto a alimento se prohíben según el ESTADO del lote,
-- sea cual sea la causa que se escriba.
CREATE OR REPLACE FUNCTION mes.solo_calidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE actual text;
BEGIN
    PERFORM mes.candado_calidad();
    IF NOT mes.tiene_rol(NEW.persona, 'CA') THEN
        RAISE EXCEPTION 'Solo Calidad puede asignar el destino';
    END IF;
    IF NEW.destino IN ('REPROCESO', 'OTRO_CANAL', 'CONCESION', 'LIBERACION') THEN
        SELECT estado INTO actual FROM mes.estado_calidad WHERE unidad = NEW.unidad;
        IF actual IN ('RETENIDO', 'DESTRUIDO') THEN
            RAISE EXCEPTION 'El lote % está %: nada suyo puede volver a ser alimento', NEW.unidad, lower(actual);
        END IF;
        IF EXISTS (SELECT 1 FROM mes.devolucion d WHERE d.unidad = NEW.unidad)
           OR EXISTS (SELECT 1 FROM mes.disposicion p WHERE p.unidad = NEW.unidad AND p.causa IN ('DEVUELTO', 'VENCIDO'))
           OR EXISTS (SELECT 1 FROM mes.unidad u WHERE u.id = NEW.unidad AND u.vence < (NEW.en AT TIME ZONE 'America/Bogota')::date) THEN
            RAISE EXCEPTION 'El lote % fue devuelto o está vencido: no puede volver a ser alimento', NEW.unidad;
        END IF;
    END IF;
    RETURN NEW;
END $$;

INSERT INTO mes.esquema_version (version) VALUES (2);
