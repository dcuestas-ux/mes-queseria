-- Versión 8: doble crema (Q2) y mozzarella (Q3). Rutas, ingredientes y condiciones: README que está en Git (6.2 a 6.5).
-- Los pasos son una propuesta armada a partir de eso: Calidad debe revisarlos antes de aprobar cada receta.

ALTER TABLE mes.producto ADD COLUMN tina mes.codigo REFERENCES mes.equipo;
UPDATE mes.producto SET tina = CASE id::text WHEN 'Q1' THEN 'TQ-301' WHEN 'Q2' THEN 'TQ-302' WHEN 'Q3' THEN 'TQ-303' END;

-- E17: la mozzarella no pasa por la termoformadora que cuenta el SCADA
INSERT INTO mes.equipo (id, nombre, nivel, padre) VALUES ('E17', 'Empacadora al vacío y túnel (mozzarella)', 'UNIDAD', 'EMPAQUE')
ON CONFLICT (id) DO NOTHING;
INSERT INTO mes.material (id, nombre, unidad_medida) VALUES ('CULTIVO_TERMOFILO', 'Cultivo termófilo de trabajo', 'L'), ('CREMA', 'Crema pasteurizada 40 %', 'kg')
ON CONFLICT (id) DO NOTHING;

-- Lo que un paso pide para poder terminarlo
ALTER TABLE mes.receta_fase ADD COLUMN exige text CHECK (exige IN ('PH_ELASTICIDAD', 'CREMA'));

-- Ingredientes de cada receta, por cada 100 L de leche. INICIO: al abrir la tina. HILADO: en la hiladora.
-- La sal va según la masa de cuajada y todavía no se anota.
CREATE TABLE mes.receta_ingrediente (
    receta    mes.codigo NOT NULL,
    version   int NOT NULL,
    material  mes.codigo NOT NULL REFERENCES mes.material,
    por_100_l numeric NOT NULL CHECK (por_100_l > 0),
    momento   text NOT NULL CHECK (momento IN ('INICIO', 'HILADO')),
    PRIMARY KEY (receta, version, material),
    FOREIGN KEY (receta, version) REFERENCES mes.receta
);
INSERT INTO mes.receta_ingrediente (receta, version, material, por_100_l, momento)
SELECT v.receta, r.version, v.material, v.dosis, v.momento
FROM (VALUES ('RM-Q1', 'CULTIVO_MESOFILO', 0.5, 'INICIO'), ('RM-Q1', 'CACL2', 15, 'INICIO'), ('RM-Q1', 'CUAJO', 25, 'INICIO'),
             ('RM-Q2', 'CULTIVO_MESOFILO', 0.5, 'INICIO'), ('RM-Q2', 'CUAJO', 25, 'INICIO'), ('RM-Q2', 'CREMA', 1, 'HILADO'),
             ('RM-Q3', 'CULTIVO_TERMOFILO', 1, 'INICIO'), ('RM-Q3', 'CACL2', 10, 'INICIO'), ('RM-Q3', 'CUAJO', 25, 'INICIO'))
     AS v(receta, material, dosis, momento)
JOIN mes.receta r ON r.id = v.receta AND r.version = 3;
-- el candado se pone DESPUÉS de cargarlos: la receta de campesino puede estar ya aprobada
CREATE TRIGGER receta_fija BEFORE INSERT OR UPDATE OR DELETE ON mes.receta_ingrediente FOR EACH ROW EXECUTE FUNCTION mes.regla_receta_fase();

INSERT INTO mes.receta_fase (receta, version, orden, nombre, estandar_min, exige)
SELECT v.receta, 3, v.orden, v.nombre, v.minutos, v.exige
FROM (VALUES
    ('RM-Q2', 1, 'Verificar la tina', NULL::numeric, NULL::text), ('RM-Q2', 2, 'Cargar la leche', NULL, NULL), ('RM-Q2', 3, 'Ajustar temperatura', NULL, NULL),
    ('RM-Q2', 4, 'Dosificar', NULL, NULL), ('RM-Q2', 5, 'Coagular y cortar', 35, NULL), ('RM-Q2', 6, 'Acidificar', 150, 'PH_ELASTICIDAD'),
    ('RM-Q2', 7, 'Hilar y agregar crema', NULL, 'CREMA'), ('RM-Q2', 8, 'Enfriar', 360, NULL),
    ('RM-Q3', 1, 'Verificar la tina', NULL, NULL), ('RM-Q3', 2, 'Cargar la leche', NULL, NULL), ('RM-Q3', 3, 'Ajustar temperatura', NULL, NULL),
    ('RM-Q3', 4, 'Dosificar', NULL, NULL), ('RM-Q3', 5, 'Coagular, cortar y cocinar', NULL, NULL), ('RM-Q3', 6, 'Acidificar', 210, 'PH_ELASTICIDAD'),
    ('RM-Q3', 7, 'Hilar y moldear', NULL, NULL), ('RM-Q3', 8, 'Enfriar en agua', 60, NULL), ('RM-Q3', 9, 'Salmuera', 420, NULL)
) AS v(receta, orden, nombre, minutos, exige)
WHERE EXISTS (SELECT 1 FROM mes.receta r WHERE r.id = v.receta AND r.version = 3 AND r.estado = 'borrador')
ON CONFLICT DO NOTHING;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('ph_hilado_min', 1, 5.1, 'pH mínimo para hilar (README 6.4)'),
    ('ph_hilado_max', 1, 5.3, 'pH máximo para hilar (README 6.4)');

-- Las piezas de la mozzarella se anotan a mano en E17: también se pueden corregir, sin bajar de lo ya despachado
CREATE OR REPLACE FUNCTION mes.corregir_unidad(u text, que text, nuevo text, porque text, quien int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE fila mes.unidad%ROWTYPE; viejo text; a_mano boolean;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO fila FROM mes.unidad WHERE id::text = u;
    -- un producto sin identificar nunca cuenta como anotado a mano (sin el coalesce quedaría «no se sabe»)
    a_mano := coalesce(fila.tipo = 'LOTE_PRODUCTO' AND fila.producto = 'Q3' AND que = 'cantidad'
              AND EXISTS (SELECT 1 FROM mes.lote_fase f WHERE f.unidad = fila.id AND f.fase = 'Empaque (E17)'), false);
    IF fila.id IS NULL OR NOT (fila.tipo IN ('PARTIDA', 'LOTE_MATERIAL') OR a_mano) THEN
        RAISE EXCEPTION 'Solo se corrigen así las partidas, los lotes de tina y las piezas anotadas en E17';
    END IF;
    IF NOT (mes.tiene_rol(quien, 'CA') OR (que <> 'vence' AND mes.tiene_rol(quien, 'JQ'))) THEN
        RAISE EXCEPTION '%', CASE WHEN que = 'vence' THEN 'El vencimiento solo lo corrige Calidad' ELSE 'Esto solo lo corrigen Calidad o la jefatura' END;
    END IF;
    IF nuevo IS NULL OR length(trim(nuevo)) = 0 THEN RAISE EXCEPTION 'Falta el dato nuevo'; END IF;
    IF a_mano AND nuevo::numeric < coalesce((SELECT sum(d.cantidad) FROM mes.despacho_vigente d WHERE d.unidad = fila.id), 0) THEN
        RAISE EXCEPTION 'Ya se despacharon más piezas que esas';
    END IF;
    IF que = 'referencia' THEN
        SELECT referencia INTO viejo FROM mes.partida_origen WHERE unidad = fila.id;
        UPDATE mes.partida_origen SET referencia = nuevo WHERE unidad = fila.id;
    ELSIF que = 'cantidad' AND (fila.tipo = 'PARTIDA' OR a_mano) THEN
        viejo := fila.cantidad::text;
        UPDATE mes.unidad SET cantidad = nuevo::numeric WHERE id = fila.id;
    ELSIF que = 'vence' AND fila.tipo = 'PARTIDA' THEN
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

-- ───────── la lista de correcciones, con los datos nuevos en palabras ─────────
CREATE OR REPLACE FUNCTION mes.texto_medida(variable text, valor numeric) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE variable
        WHEN 'alcohol_estable' THEN CASE WHEN valor = 1 THEN 'estable' ELSE 'inestable' END
        WHEN 'antibioticos_positivo' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'adulteracion_positiva' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'elasticidad' THEN CASE WHEN valor = 1 THEN 'satisfactoria' ELSE 'no satisfactoria' END
        ELSE replace(valor::text, '.', ',') END
$$;

-- `otra` es la partida o el lote que se quitó: así al rastrear una leche se ve que alguna vez estuvo en un lote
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
                WHEN 'queso_obtenido' THEN 'Kilos de queso' WHEN 'humedad_queso' THEN 'Humedad del queso' WHEN 'ph' THEN 'pH' WHEN 'elasticidad' THEN 'Prueba de elasticidad' ELSE n.variable END
           || ': ' || mes.texto_medida(o.variable, o.valor) || ' → ' || mes.texto_medida(n.variable, n.valor), n.motivo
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

GRANT SELECT, INSERT ON mes.receta_ingrediente TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (8);
