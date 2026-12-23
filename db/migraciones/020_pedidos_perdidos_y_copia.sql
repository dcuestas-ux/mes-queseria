-- Versión 20:
--   1. Un pedido que el SCADA perdió (se reinició y ya no lo tiene) se puede cerrar en el MES. Lo declara el jefe de
--      quesería, con motivo; queda en la historia y no se le manda nada al SCADA.
--   2. El usuario del MES puede LEER los consecutivos. Era lo que le faltaba para sacar la copia de la base.

ALTER TABLE mes.orden DROP CONSTRAINT orden_estado_check;
ALTER TABLE mes.orden ADD CONSTRAINT orden_estado_check CHECK (estado IN
    ('PLANEADA', 'LIBERADA', 'EN_CURSO', 'CUMPLIDA', 'COMPLETADA', 'CERRADA_INCOMPLETA', 'RETIRADA', 'REEMPLAZADA', 'PERDIDA'));

ALTER TABLE mes.envio_resultado DROP CONSTRAINT envio_resultado_estado_check;
ALTER TABLE mes.envio_resultado ADD CONSTRAINT envio_resultado_estado_check CHECK (estado IN
    ('ENVIADO', 'ACEPTADO', 'RECHAZADO', 'HECHO', 'FALLIDO', 'SIN_RESPUESTA', 'PERDIDO'));

CREATE FUNCTION mes.regla_pedido_perdido() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.estado = 'PERDIDO' THEN
        IF NEW.fuente <> 'PERSONA' OR NEW.persona IS NULL OR NOT mes.tiene_rol(NEW.persona, 'JQ') THEN
            RAISE EXCEPTION 'Un pedido que el SCADA perdió lo cierra el jefe de quesería';
        END IF;
        IF length(trim(coalesce(NEW.detalle, ''))) < 10 THEN
            RAISE EXCEPTION 'Para cerrar un pedido perdido hay que decir por qué';
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.envio_resultado FOR EACH ROW EXECUTE FUNCTION mes.regla_pedido_perdido();

GRANT SELECT ON ALL SEQUENCES IN SCHEMA mes TO mes_app;
-- y los que creen las actualizaciones que vengan (las aplica el mismo usuario administrador)
ALTER DEFAULT PRIVILEGES IN SCHEMA mes GRANT SELECT ON SEQUENCES TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (20);
