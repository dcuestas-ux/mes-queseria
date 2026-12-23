-- Versión 23: las devoluciones se pueden anotar. Cada una dice de qué despacho vuelve y cuántas piezas.
--   * Lo devuelto sigue contando como despachado: no vuelve a la venta. Un despacho con devolución ya no se anula ni se
--     corrige, porque eso devolvería esas piezas a las existencias.
--   * Lo que del mismo lote sigue en la planta queda RETENIDO y Calidad decide (decisión del usuario). Antes cualquier
--     devolución condenaba el lote entero para siempre.
--   * Sigue como antes: nada de un lote con devolución puede volver a PROCESO (reproceso, otro canal) y un lote con
--     devolución usado como material de otro lo bloquea. Una devolución sin despacho (no la anota la pantalla) condena.

ALTER TABLE mes.devolucion ADD COLUMN despacho bigint REFERENCES mes.despacho, ADD COLUMN piezas int CHECK (piezas > 0);

CREATE FUNCTION mes.regla_devolucion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE d mes.despacho%ROWTYPE; ya int;
BEGIN
    IF NEW.despacho IS NULL THEN
        RETURN NEW;
    END IF;
    IF NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ') OR mes.tiene_rol(NEW.persona, 'OP') OR mes.tiene_rol(NEW.persona, 'VP')) THEN
        RAISE EXCEPTION 'Esa persona no puede anotar devoluciones';
    END IF;
    SELECT x.* INTO d FROM mes.despacho x WHERE x.num = NEW.despacho
        AND NOT EXISTS (SELECT 1 FROM mes.anulacion_despacho a WHERE a.despacho = x.num);
    IF NOT FOUND OR d.unidad <> NEW.unidad THEN
        RAISE EXCEPTION 'Ese despacho no es de ese lote o ya se anuló';
    END IF;
    IF NEW.piezas IS NULL THEN
        RAISE EXCEPTION 'Falta cuántas piezas volvieron';
    END IF;
    SELECT coalesce(sum(r.piezas), 0) INTO ya FROM mes.devolucion r WHERE r.despacho = NEW.despacho;
    IF NEW.piezas > d.cantidad - ya THEN
        RAISE EXCEPTION 'De ese despacho solo quedan % piezas por devolver', d.cantidad - ya;
    END IF;
    IF NEW.en < d.en THEN
        RAISE EXCEPTION 'La devolución no puede ser anterior al despacho';
    END IF;
    IF length(trim(NEW.motivo)) < 5 THEN
        RAISE EXCEPTION 'Escribe qué pasó (al menos 5 letras)';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.devolucion FOR EACH ROW EXECUTE FUNCTION mes.regla_devolucion();

-- la retención la pone la base, para que no dependa de la pantalla
CREATE FUNCTION mes.retener_por_devolucion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE actual text; remision text;
BEGIN
    IF NEW.despacho IS NULL THEN
        RETURN NULL;
    END IF;
    SELECT estado INTO actual FROM mes.estado_calidad WHERE unidad = NEW.unidad;
    IF actual IS NULL OR actual IN ('PENDIENTE', 'LIBERADO', 'CONCESION', 'RETENIDO') THEN
        SELECT d.remision INTO remision FROM mes.despacho d WHERE d.num = NEW.despacho;
        INSERT INTO mes.decision_calidad (unidad, estado, motivo, automatica)
        VALUES (NEW.unidad, 'RETENIDO', format('Devolución de un cliente: %s piezas de la remisión %s. Calidad debe revisar lo que queda en la planta', NEW.piezas, remision), true);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER retiene AFTER INSERT ON mes.devolucion FOR EACH ROW EXECUTE FUNCTION mes.retener_por_devolucion();

CREATE FUNCTION mes.regla_anular_con_devolucion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF EXISTS (SELECT 1 FROM mes.devolucion r WHERE r.despacho = NEW.despacho) THEN
        RAISE EXCEPTION 'Ese despacho tiene una devolución anotada: ya no se puede anular ni corregir';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_devolucion BEFORE INSERT ON mes.anulacion_despacho FOR EACH ROW EXECUTE FUNCTION mes.regla_anular_con_devolucion();

-- Lo que impide usar o despachar un lote POR SÍ MISMO. «mes.impedimento» (lo estricto) sigue juzgando lo que se usa
-- como material y los antecesores.
CREATE FUNCTION mes.impedimento_propio(u text) RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT coalesce(
        (SELECT 'está ' || lower(e.estado) FROM mes.estado_calidad e
          WHERE e.unidad::text = u AND e.estado IN ('RETENIDO', 'DESTRUIDO', 'OTRO_DESTINO')),
        (SELECT 'fue ' || lower(d.causa) FROM mes.devolucion d WHERE d.unidad::text = u AND d.despacho IS NULL LIMIT 1),
        (SELECT 'fue ' || lower(p.causa) FROM mes.disposicion p
          WHERE p.unidad::text = u AND p.causa IN ('DEVUELTO', 'VENCIDO')
            AND NOT EXISTS (SELECT 1 FROM mes.devolucion d WHERE d.unidad::text = u AND d.despacho IS NOT NULL) LIMIT 1))
$$;

CREATE OR REPLACE FUNCTION mes.regla_despacho() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE u mes.unidad%ROWTYPE; actual text; malo record; viejo mes.despacho%ROWTYPE;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO u FROM mes.unidad WHERE id = NEW.unidad;
    IF u.tipo <> 'LOTE_PRODUCTO' THEN
        RAISE EXCEPTION 'Solo se despachan lotes de producto empacado';
    END IF;
    -- Corregir un despacho que ya salió: se puede aunque el lote se haya retenido después (la verdad hay que poder
    -- anotarla), pero solo en la MISMA operación que anula el anterior, del mismo lote y sin subir las piezas.
    IF NEW.reemplaza IS NOT NULL THEN
        SELECT d.* INTO viejo FROM mes.despacho d JOIN mes.anulacion_despacho a ON a.despacho = d.num
         WHERE d.num = NEW.reemplaza AND a.en = now();
        IF NOT FOUND OR viejo.unidad <> NEW.unidad OR NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ')) THEN
            RAISE EXCEPTION 'Ese reemplazo de despacho no es válido';
        END IF;
        IF NEW.cantidad <= viejo.cantidad THEN RETURN NEW; END IF;
    END IF;
    SELECT estado INTO actual FROM mes.estado_calidad WHERE unidad = NEW.unidad;
    IF actual IS NULL OR actual NOT IN ('LIBERADO', 'CONCESION') THEN
        RAISE EXCEPTION 'No se puede despachar %: Calidad no lo ha liberado (estado: %)', NEW.unidad, coalesce(actual, 'sin decisión');
    END IF;
    IF u.vence IS NULL THEN
        RAISE EXCEPTION 'No se puede despachar %: no tiene fecha de vencimiento', NEW.unidad;
    END IF;
    IF u.vence < (NEW.en AT TIME ZONE 'America/Bogota')::date THEN
        RAISE EXCEPTION 'No se puede despachar %: está vencido', NEW.unidad;
    END IF;
    -- el propio lote no queda condenado por una devolución registrada con su despacho (queda retenido y decide Calidad);
    -- lo que viene de atrás se juzga como siempre
    SELECT x.unidad, x.porque INTO malo
      FROM (SELECT NEW.unidad::text AS unidad, mes.impedimento_propio(NEW.unidad::text) AS porque
            UNION ALL SELECT a.unidad::text, mes.impedimento(a.unidad::text) FROM mes.atras(NEW.unidad) a) x
     WHERE x.porque IS NOT NULL LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'No se puede despachar %: % %', NEW.unidad, malo.unidad, malo.porque;
    END IF;
    RETURN NEW;
END $$;

INSERT INTO mes.esquema_version (version) VALUES (23);
