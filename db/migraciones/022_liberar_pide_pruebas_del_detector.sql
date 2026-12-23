-- Versión 22: un lote empacado no se libera ni se despacha sin una prueba buena del detector de metales y otra del
-- expulsor que lo cubran. Antes solo contaban las pruebas que NO pasaban (retienen); ninguna se exigía.
-- «Cubre»: la última prueba de cada equipo hecha antes de empezar el lote pasó, y tiene como mucho las horas del
-- parámetro. Además no puede haber una falla posterior que alcance al lote (sin una prueba buena entre el comienzo del
-- lote y la falla) y que no se haya repetido con éxito. No aplica a la mozzarella: falta saber si pasa por el detector.

-- Cuándo empezó a producirse cada lote, según el SCADA. La base no lo tenía. Es historia: si después llega una hora
-- más temprana se agrega y vale la más temprana, que es la que más exige.
CREATE TABLE mes.lote_inicio (
    unidad      mes.codigo NOT NULL REFERENCES mes.unidad,
    inicio      timestamptz NOT NULL,
    registrado  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (unidad, inicio)
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.lote_inicio FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.lote_inicio FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();
GRANT SELECT, INSERT ON mes.lote_inicio TO mes_app;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('prueba_detector_vigencia_h', 1, 7, 'Horas que puede tener, al empezar el lote, la prueba del detector y del expulsor que lo cubre (un turno). POR CONFIRMAR por Calidad');

-- Lo que le falta a un lote para estar cubierto, en palabras; nada si está cubierto o si la regla no le aplica
CREATE FUNCTION mes.falta_prueba(u text) RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE fila mes.unidad%ROWTYPE; empezo timestamptz; horas numeric; eq text; cual text; ultima record; falta text[] := ARRAY[]::text[];
BEGIN
    SELECT * INTO fila FROM mes.unidad WHERE id::text = u;
    IF fila.id IS NULL OR fila.tipo <> 'LOTE_PRODUCTO' OR coalesce(fila.producto::text, '') = 'Q3' THEN
        RETURN NULL;
    END IF;
    SELECT min(i.inicio) INTO empezo FROM mes.lote_inicio i WHERE i.unidad::text = u;
    IF empezo IS NULL THEN
        RETURN 'no se sabe cuándo empezó a producirse, así que no se sabe qué prueba del detector lo cubre';
    END IF;
    SELECT p.valor INTO horas FROM mes.parametro p WHERE p.nombre = 'prueba_detector_vigencia_h' ORDER BY p.version DESC LIMIT 1;
    FOREACH eq IN ARRAY ARRAY['DETECTOR', 'EXPULSOR'] LOOP
        cual := CASE eq WHEN 'DETECTOR' THEN 'del detector' ELSE 'del expulsor' END;
        SELECT v.resultado, v.hecha_en INTO ultima FROM mes.verificacion v
            WHERE v.equipo = eq AND v.hecha_en <= empezo ORDER BY v.hecha_en DESC, v.num DESC LIMIT 1;
        IF NOT FOUND THEN
            falta := array_append(falta, format('no hay una prueba %s hecha antes de empezar', cual));
        ELSIF ultima.resultado <> 'CONFORME' THEN
            falta := array_append(falta, format('la última prueba %s antes de empezar no pasó', cual));
        ELSIF ultima.hecha_en < empezo - make_interval(secs => (horas * 3600)::double precision) THEN
            falta := array_append(falta, format('la prueba %s se hizo más de %s horas antes de empezar', cual, horas));
        ELSIF EXISTS (SELECT 1 FROM mes.verificacion f WHERE f.equipo = eq AND f.resultado = 'NO_CONFORME' AND f.hecha_en > empezo
                AND NOT EXISTS (SELECT 1 FROM mes.verificacion g WHERE g.equipo = eq AND g.resultado = 'CONFORME' AND g.hecha_en > empezo AND g.hecha_en < f.hecha_en)
                AND NOT EXISTS (SELECT 1 FROM mes.verificacion g WHERE g.equipo = eq AND g.resultado = 'CONFORME' AND g.hecha_en > f.hecha_en)) THEN
            falta := array_append(falta, format('una prueba %s no pasó después y no se ha repetido con éxito', cual));
        END IF;
    END LOOP;
    IF cardinality(falta) = 0 THEN
        RETURN NULL;
    END IF;
    RETURN 'faltan pruebas que lo cubran: ' || array_to_string(falta, '; ');
END $$;

-- Los nombres hacen que se disparen después de «regla» y de «regla_con_tina»
CREATE FUNCTION mes.regla_decision_con_pruebas() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE porque text;
BEGIN
    PERFORM mes.candado_calidad();
    IF NEW.estado IN ('LIBERADO', 'CONCESION') THEN
        porque := mes.falta_prueba(NEW.unidad::text);
        IF porque IS NOT NULL THEN
            RAISE EXCEPTION 'No se puede liberar %: %. Se anotan en Calidad → Pruebas del detector, con la hora en que se hicieron', NEW.unidad, porque;
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_pruebas BEFORE INSERT ON mes.decision_calidad FOR EACH ROW EXECUTE FUNCTION mes.regla_decision_con_pruebas();

-- Igual que con la tina: lo liberado antes tampoco sale; corregir un despacho que ya salió, sin subir las piezas, sí
CREATE FUNCTION mes.regla_despacho_con_pruebas() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE porque text;
BEGIN
    IF NEW.reemplaza IS NOT NULL AND NEW.cantidad <= (SELECT d.cantidad FROM mes.despacho d WHERE d.num = NEW.reemplaza) THEN
        RETURN NEW;
    END IF;
    porque := mes.falta_prueba(NEW.unidad::text);
    IF porque IS NOT NULL THEN
        RAISE EXCEPTION 'No se puede despachar %: %', NEW.unidad, porque;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_pruebas BEFORE INSERT ON mes.despacho FOR EACH ROW EXECUTE FUNCTION mes.regla_despacho_con_pruebas();

INSERT INTO mes.esquema_version (version) VALUES (22);
