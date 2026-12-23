-- Versión 21: un lote empacado no se libera ni se despacha si no se sabe de qué tina salió.
-- Sin esa unión no tiene antecesores: la leche o el insumo bloqueado no lo frenaba y el rastreo hacia atrás se cortaba.
-- Aplica a campesino y doble crema, que cuenta el SCADA y se unen a mano; la mozzarella nace unida en E17.

CREATE FUNCTION mes.tiene_tina(u text) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia::text = u)
$$;

CREATE FUNCTION mes.regla_decision_con_tina() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF NEW.estado IN ('LIBERADO', 'CONCESION')
       AND (SELECT tipo FROM mes.unidad WHERE id = NEW.unidad) = 'LOTE_PRODUCTO'
       AND NOT mes.tiene_tina(NEW.unidad::text) THEN
        RAISE EXCEPTION 'No se puede liberar %: no se sabe de qué tina salió. Primero únelo con su lote de tina en Producción → Leche y tina', NEW.unidad;
    END IF;
    RETURN NEW;
END $$;
-- se dispara después de «regla» (van en orden alfabético): primero se dice lo de siempre
CREATE TRIGGER regla_con_tina BEFORE INSERT ON mes.decision_calidad FOR EACH ROW EXECUTE FUNCTION mes.regla_decision_con_tina();

-- Lo que se liberó antes de esta regla tampoco sale hasta que se una. Corregir un despacho que ya salió, sin subir las
-- piezas, se sigue pudiendo: la verdad hay que poder anotarla.
CREATE FUNCTION mes.regla_despacho_con_tina() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.reemplaza IS NOT NULL AND NEW.cantidad <= (SELECT d.cantidad FROM mes.despacho d WHERE d.num = NEW.reemplaza) THEN
        RETURN NEW;
    END IF;
    IF NOT mes.tiene_tina(NEW.unidad::text) THEN
        RAISE EXCEPTION 'No se puede despachar %: no se sabe de qué tina salió', NEW.unidad;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_con_tina BEFORE INSERT ON mes.despacho FOR EACH ROW EXECUTE FUNCTION mes.regla_despacho_con_tina();

INSERT INTO mes.esquema_version (version) VALUES (21);
