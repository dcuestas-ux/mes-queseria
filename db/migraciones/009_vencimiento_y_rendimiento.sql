-- Versión 9: vencimiento de los lotes empacados, salida del silo, rendimiento y las puertas para corregirlos.
-- (La limpieza de la tina ya tenía su tabla desde la versión 1.)

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('vida_util_Q1_dias', 1, 15, 'Vida útil del campesino: 15 a 20 días (desglose del proceso, 3.7). Se toma el mínimo: lo confirma Calidad'),
    ('vida_util_Q2_dias', 1, 30, 'Vida útil del doble crema: 30 a 45 días. Se toma el mínimo: lo confirma Calidad'),
    ('vida_util_Q3_dias', 1, 30, 'Vida útil de la mozzarella: 30 a 45 días. Se toma el mínimo: lo confirma Calidad'),
    ('rendimiento_banda_min_pct', 1, 90, 'Banda de PRUEBA de la eficiencia frente al teórico; la verdadera sale de la línea base de cada queso'),
    ('rendimiento_banda_max_pct', 1, 110, 'Banda de PRUEBA de la eficiencia frente al teórico');

-- La aplicación puede COMPLETAR una vez las piezas que faltaban y el vencimiento de un lote empacado. Nada más.
CREATE OR REPLACE FUNCTION mes.regla_cantidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF current_user = 'mes_app' AND (
           to_jsonb(NEW) - 'cantidad' - 'vence' <> to_jsonb(OLD) - 'cantidad' - 'vence'
        OR (NEW.cantidad IS DISTINCT FROM OLD.cantidad AND OLD.cantidad IS NOT NULL)
        OR (NEW.vence IS DISTINCT FROM OLD.vence AND (OLD.vence IS NOT NULL OR OLD.tipo <> 'LOTE_PRODUCTO'))) THEN
        RAISE EXCEPTION 'De la unidad % solo se puede completar la cantidad que faltaba o el vencimiento del lote empacado', OLD.id;
    END IF;
    RETURN NEW;
END $$;
GRANT UPDATE (vence) ON mes.unidad TO mes_app;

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
    SELECT x.unidad, mes.impedimento(x.unidad) AS porque INTO malo
      FROM (SELECT NEW.unidad::text AS unidad UNION SELECT a.unidad FROM mes.atras(NEW.unidad) a) x
     WHERE mes.impedimento(x.unidad) IS NOT NULL LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'No se puede despachar %: % %', NEW.unidad, malo.unidad, malo.porque;
    END IF;
    RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION mes.corregir_unidad(u text, que text, nuevo text, porque text, quien int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE fila mes.unidad%ROWTYPE; viejo text; a_mano boolean;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO fila FROM mes.unidad WHERE id::text = u;
    -- un producto sin identificar nunca cuenta como anotado a mano (sin el coalesce quedaría «no se sabe»)
    a_mano := coalesce(fila.tipo = 'LOTE_PRODUCTO' AND fila.producto = 'Q3' AND que IN ('cantidad', 'vence')
              AND EXISTS (SELECT 1 FROM mes.lote_fase f WHERE f.unidad = fila.id AND f.fase = 'Empaque (E17)'), false);
    IF fila.id IS NULL OR NOT (fila.tipo IN ('PARTIDA', 'LOTE_MATERIAL') OR a_mano) THEN
        RAISE EXCEPTION 'Solo se corrigen así las partidas, los lotes de tina y las piezas anotadas en E17';
    END IF;
    IF NOT (mes.tiene_rol(quien, 'CA') OR (que <> 'vence' AND mes.tiene_rol(quien, 'JQ'))) THEN
        RAISE EXCEPTION '%', CASE WHEN que = 'vence' THEN 'El vencimiento solo lo corrige Calidad' ELSE 'Esto solo lo corrigen Calidad o la jefatura' END;
    END IF;
    IF nuevo IS NULL OR length(trim(nuevo)) = 0 THEN RAISE EXCEPTION 'Falta el dato nuevo'; END IF;
    IF a_mano AND que = 'cantidad' AND nuevo::numeric < coalesce((SELECT sum(d.cantidad) FROM mes.despacho_vigente d WHERE d.unidad = fila.id), 0) THEN
        RAISE EXCEPTION 'Ya se despacharon más piezas que esas';
    END IF;
    IF que = 'referencia' THEN
        SELECT referencia INTO viejo FROM mes.partida_origen WHERE unidad = fila.id;
        UPDATE mes.partida_origen SET referencia = nuevo WHERE unidad = fila.id;
    ELSIF que = 'cantidad' AND (fila.tipo = 'PARTIDA' OR a_mano) THEN
        viejo := fila.cantidad::text;
        UPDATE mes.unidad SET cantidad = nuevo::numeric WHERE id = fila.id;
    ELSIF que = 'vence' AND (fila.tipo = 'PARTIDA' OR a_mano) THEN
        viejo := fila.vence::text;
        UPDATE mes.unidad SET vence = nuevo::date WHERE id = fila.id;
    ELSIF que = 'creada_en' AND NOT a_mano THEN
        viejo := to_char(fila.creada_en AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI');
        UPDATE mes.unidad SET creada_en = nuevo::timestamptz WHERE id = fila.id;
        nuevo := to_char(nuevo::timestamptz AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI');
    ELSE
        RAISE EXCEPTION 'Ese dato no se puede corregir';
    END IF;
    IF viejo IS NULL THEN RAISE EXCEPTION 'Esa unidad no tiene ese dato'; END IF;
    INSERT INTO mes.correccion (unidad, campo, antes, despues, motivo, persona) VALUES (fila.id, que, viejo, nuevo, porque, quien);
END $$;

CREATE OR REPLACE VIEW mes.historial_correcciones AS
    SELECT c.en, c.unidad::text AS unidad, NULL::text AS otra, c.persona,
           CASE c.campo WHEN 'referencia' THEN 'Origen de la partida'
                        WHEN 'cantidad' THEN CASE WHEN EXISTS (SELECT 1 FROM mes.unidad p WHERE p.id = c.unidad AND p.tipo = 'LOTE_PRODUCTO')
                                             THEN 'Piezas empacadas' ELSE 'Cantidad recibida' END
                        WHEN 'vence' THEN 'Vencimiento' ELSE 'Hora' END || ': ' || c.antes || ' → ' || c.despues AS que, c.motivo
    FROM mes.correccion c
    UNION ALL
    SELECT n.registrado, n.unidad::text, NULL, n.persona,
           CASE n.variable WHEN 'temperatura_llegada' THEN 'Temperatura de llegada' WHEN 'acidez' THEN 'Acidez' WHEN 'densidad' THEN 'Densidad'
                WHEN 'grasa' THEN 'Grasa' WHEN 'proteina' THEN 'Proteína' WHEN 'alcohol_estable' THEN 'Prueba de alcohol'
                WHEN 'antibioticos_positivo' THEN 'Antibióticos' WHEN 'adulteracion_positiva' THEN 'Adulteración'
                WHEN 'pasteurizacion_temperatura' THEN 'Temperatura de pasteurización' WHEN 'pasteurizacion_retencion' THEN 'Segundos de pasteurización'
                WHEN 'queso_obtenido' THEN 'Kilos de queso' WHEN 'humedad_queso' THEN 'Humedad del queso' WHEN 'ph' THEN 'pH' WHEN 'elasticidad' THEN 'Prueba de elasticidad' WHEN 'grasa_tina' THEN 'Grasa de la leche en la tina'
                WHEN 'proteina_tina' THEN 'Proteína de la leche en la tina' WHEN 'salida_silo' THEN 'Salida del silo' ELSE n.variable END
           || ': ' || CASE WHEN n.variable = 'salida_silo'
                   THEN to_char(o.en AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI') || ' → ' || to_char(n.en AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI')
                   ELSE mes.texto_medida(o.variable, o.valor) || ' → ' || mes.texto_medida(n.variable, n.valor) END, n.motivo
    FROM mes.lectura n JOIN mes.lectura o ON o.num = n.corrige
    UNION ALL
    SELECT n.registrado, n.unidad::text, NULL, n.persona,
           'Paso «' || n.fase || '»: ' ||
           coalesce(to_char(o.inicio AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI'), '—') || ' a ' ||
           coalesce(to_char(o.fin AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI'), 'en curso') || ' → ' ||
           CASE WHEN n.inicio IS NULL THEN 'se quitó'
                ELSE to_char(n.inicio AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI') || ' a ' ||
                     coalesce(to_char(n.fin AT TIME ZONE 'America/Bogota', 'DD/MM HH24:MI'), 'en curso') END,
           n.motivo_correccion
    FROM mes.lote_fase n JOIN mes.lote_fase o ON o.num = n.corrige
    WHERE NOT (o.fin IS NULL AND n.fin IS NOT NULL AND n.inicio IS NOT DISTINCT FROM o.inicio AND n.motivo_correccion = 'fin del paso')
    UNION ALL
    SELECT a.en, g.hacia::text, g.desde::text, a.persona,
           CASE WHEN EXISTS (SELECT 1 FROM mes.genealogia_vigente v WHERE v.desde = g.desde AND v.hacia = g.hacia AND v.cantidad IS NOT NULL)
                     AND g.cantidad IS NOT NULL
                THEN CASE WHEN g.unidad_medida = 'L' THEN 'Litros de ' ELSE 'Cantidad (' || g.unidad_medida || ') de ' END || g.desde || ' en ' || g.hacia || ': antes ' || g.cantidad
                ELSE 'Se quitó que ' || g.hacia || ' venía de ' || g.desde || coalesce(' (' || g.cantidad || ' ' || g.unidad_medida || ')', '') END,
           a.motivo
    FROM mes.anulacion_genealogia a JOIN mes.genealogia g ON g.num = a.genealogia
    UNION ALL
    SELECT a.en, d.unidad::text, NULL, a.persona,
           'Despacho ' || d.remision || ' a ' || d.cliente || ', ' || d.cantidad || ' piezas: ' ||
           coalesce((SELECT 'quedó ' || n.remision || ' a ' || n.cliente || ', ' || n.cantidad || ' piezas' FROM mes.despacho n WHERE n.reemplaza = d.num), 'anulado'),
           a.motivo
    FROM mes.anulacion_despacho a JOIN mes.despacho d ON d.num = a.despacho;

INSERT INTO mes.esquema_version (version) VALUES (9);
