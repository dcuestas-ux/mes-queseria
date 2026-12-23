-- Versión 4. La línea tiene un actuador que saca las piezas rechazadas (lo vio el usuario en la simulación de NX).
--   · Una detección de metal que se expulsa ya NO retiene sola el turno.
--   · Se retiene si falla la prueba del detector o del expulsor, o si no cuadran los dos conteos de rechazos.
--   · Hay UN solo actuador para todo lo que se rechaza: mientras el metal no salga aparte, lo rechazado por bajo peso
--     no puede volver a ser alimento.

-- Pruebas del detector (con testigos) y del expulsor (que el testigo de verdad llegue al depósito de rechazo)
CREATE TABLE mes.verificacion (
    num        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    equipo     text NOT NULL CHECK (equipo IN ('DETECTOR', 'EXPULSOR')),
    resultado  text NOT NULL CHECK (resultado IN ('CONFORME', 'NO_CONFORME')),
    hecha_en   timestamptz NOT NULL,
    persona    int NOT NULL REFERENCES mes.persona,
    nota       text,
    origen     mes.origen_dato NOT NULL,
    registrada timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.verificacion FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.verificacion FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER sin_simulados BEFORE INSERT ON mes.verificacion FOR EACH ROW EXECUTE FUNCTION mes.sin_simulados();

-- Anotar una falla la puede cualquiera (es lo seguro). Decir que PASÓ acorta lo que se retiene: solo Calidad.
CREATE FUNCTION mes.regla_verificacion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF NOT EXISTS (SELECT 1 FROM mes.persona WHERE id = NEW.persona AND activo) THEN
        RAISE EXCEPTION 'La persona no está activa';
    END IF;
    IF NEW.resultado = 'CONFORME' AND NOT mes.tiene_rol(NEW.persona, 'CA') THEN
        RAISE EXCEPTION 'Solo Calidad puede anotar que una prueba pasó';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.verificacion FOR EACH ROW EXECUTE FUNCTION mes.regla_verificacion();

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('metal_sale_separado', 1, 0,
     '1 = las piezas con metal salen por un lado distinto del resto de rechazadas. 0 = salen juntas: lo rechazado por bajo peso no vuelve a ser alimento.'),
    ('descuadre_rechazos_tolerado', 1, 0,
     'Diferencia admitida en un turno entre los rechazos que cuenta el controlador y los que informa la inspección. Calibrar con P1 real.');
-- «metal_detecciones_para_retener» queda en la historia: desde esta versión ya no se usa.

CREATE OR REPLACE FUNCTION mes.solo_calidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE actual text; separado numeric;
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
        IF NEW.causa = 'BAJO_PESO' THEN
            SELECT valor INTO separado FROM mes.parametro WHERE nombre = 'metal_sale_separado' ORDER BY version DESC LIMIT 1;
            IF separado IS DISTINCT FROM 1 THEN
                RAISE EXCEPTION 'Las rechazadas por bajo peso salen por el mismo lado que las de metal: por ahora solo se pueden destruir';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END $$;

GRANT SELECT, INSERT ON mes.verificacion TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (4);
