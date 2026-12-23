-- Versión 10: las condiciones de cada paso. Cambian lo que la receta exige, así que van en una VERSIÓN NUEVA (4) de cada
-- receta, en borrador: la 3 sigue igual y sirve hasta que Calidad apruebe la 4. Los lotes ya hechos conservan la suya.
-- Valores: README que está en Git (6.4 y 6.5).

CREATE TABLE mes.receta_condicion (
    receta   mes.codigo NOT NULL,
    version  int NOT NULL,
    paso     text NOT NULL,
    codigo   text NOT NULL CHECK (codigo LIKE 'cond\_%'),
    orden    int NOT NULL,
    nombre   text NOT NULL,
    -- RANGO: entre mínimo y máximo · MAXIMO: menor que el máximo · REGISTRO: se anota sin límite
    -- CONFIRMACION: sin el «sí» no se termina el paso · INGREDIENTE: sin anotar la partida usada no se termina
    tipo     text NOT NULL CHECK (tipo IN ('RANGO', 'MAXIMO', 'REGISTRO', 'CONFIRMACION', 'INGREDIENTE')),
    minimo   numeric,
    maximo   numeric,
    medida   text,
    material mes.codigo REFERENCES mes.material,
    PRIMARY KEY (receta, version, codigo),
    FOREIGN KEY (receta, version) REFERENCES mes.receta,
    CHECK (tipo <> 'RANGO' OR (minimo IS NOT NULL AND maximo IS NOT NULL AND minimo <= maximo)),
    CHECK (tipo <> 'MAXIMO' OR maximo IS NOT NULL),
    CHECK ((tipo = 'INGREDIENTE') = (material IS NOT NULL))
);

INSERT INTO mes.receta (id, version, producto, litros_por_lote, piezas_esperadas)
SELECT id, 4, producto, litros_por_lote, piezas_esperadas FROM mes.receta WHERE version = 3 AND id IN ('RM-Q1', 'RM-Q2', 'RM-Q3');
INSERT INTO mes.receta_fase (receta, version, orden, nombre, estandar_min, exige)
SELECT receta, 4, orden, nombre, estandar_min, exige FROM mes.receta_fase WHERE version = 3 AND receta IN ('RM-Q1', 'RM-Q2', 'RM-Q3');
INSERT INTO mes.receta_ingrediente (receta, version, material, por_100_l, momento)
SELECT receta, 4, material, por_100_l, momento FROM mes.receta_ingrediente WHERE version = 3 AND receta IN ('RM-Q1', 'RM-Q2', 'RM-Q3');

INSERT INTO mes.receta_condicion (receta, version, paso, codigo, orden, nombre, tipo, minimo, maximo, medida, material)
SELECT v.receta, 4, v.paso, v.codigo, v.orden, v.nombre, v.tipo, v.minimo, v.maximo, v.medida, v.material
FROM (VALUES
    ('RM-Q1', 'Ajustar temperatura', 'cond_temp_leche', 1, 'Temperatura de la leche', 'RANGO', 34::numeric, 35::numeric, '°C', NULL),
    ('RM-Q1', 'Coagular y cortar', 'cond_firmeza', 1, 'Firmeza confirmada antes de cortar', 'CONFIRMACION', NULL, NULL, NULL, NULL),
    ('RM-Q1', 'Coagular y cortar', 'cond_corte', 2, 'Tamaño del corte', 'RANGO', 1.5, 2, 'cm', NULL),
    ('RM-Q1', 'Lavar y salar', 'cond_sal', 1, 'Sal agregada', 'INGREDIENTE', NULL, NULL, NULL, 'SAL'),
    ('RM-Q1', 'Orear', 'cond_temp_oreo', 1, 'Temperatura del oreo', 'RANGO', 4, 6, '°C', NULL),
    ('RM-Q1', 'Orear', 'cond_temp_centro', 2, 'Temperatura en el centro del queso', 'MAXIMO', NULL, 10, '°C', NULL),
    ('RM-Q2', 'Ajustar temperatura', 'cond_temp_leche', 1, 'Temperatura de la leche', 'RANGO', 32, 34, '°C', NULL),
    ('RM-Q2', 'Coagular y cortar', 'cond_acidez_cultivo', 1, 'Acidez alcanzada con el cultivo', 'RANGO', 0.20, 0.22, '%', NULL),
    ('RM-Q2', 'Coagular y cortar', 'cond_firmeza', 2, 'Firmeza confirmada antes de cortar', 'CONFIRMACION', NULL, NULL, NULL, NULL),
    ('RM-Q2', 'Hilar y agregar crema', 'cond_temp_agua_hilado', 1, 'Temperatura del agua de hilado', 'RANGO', 75, 80, '°C', NULL),
    ('RM-Q2', 'Hilar y agregar crema', 'cond_temp_masa', 2, 'Temperatura de la masa', 'REGISTRO', NULL, NULL, '°C', NULL),
    ('RM-Q2', 'Hilar y agregar crema', 'cond_sal', 3, 'Sal agregada', 'INGREDIENTE', NULL, NULL, NULL, 'SAL'),
    ('RM-Q2', 'Enfriar', 'cond_temp_enfriamiento', 1, 'Temperatura de enfriamiento', 'RANGO', 4, 6, '°C', NULL),
    ('RM-Q3', 'Ajustar temperatura', 'cond_temp_leche', 1, 'Temperatura de la leche', 'RANGO', 35, 37, '°C', NULL),
    ('RM-Q3', 'Coagular, cortar y cocinar', 'cond_firmeza', 1, 'Firmeza confirmada antes de cortar', 'CONFIRMACION', NULL, NULL, NULL, NULL),
    ('RM-Q3', 'Coagular, cortar y cocinar', 'cond_temp_coccion', 2, 'Temperatura de cocción', 'RANGO', 38, 40, '°C', NULL),
    ('RM-Q3', 'Hilar y moldear', 'cond_temp_agua_hilado', 1, 'Temperatura del agua de hilado', 'RANGO', 75, 80, '°C', NULL),
    ('RM-Q3', 'Hilar y moldear', 'cond_temp_masa', 2, 'Temperatura de la masa', 'REGISTRO', NULL, NULL, '°C', NULL),
    ('RM-Q3', 'Enfriar en agua', 'cond_temp_agua_fria', 1, 'Temperatura del agua fría', 'RANGO', 4, 8, '°C', NULL),
    ('RM-Q3', 'Salmuera', 'cond_salmuera', 1, 'Concentración de la salmuera', 'RANGO', 18, 20, '%', NULL)
) AS v(receta, paso, codigo, orden, nombre, tipo, minimo, maximo, medida, material)
JOIN mes.receta r ON r.id = v.receta AND r.version = 4;
CREATE TRIGGER receta_fija BEFORE INSERT OR UPDATE OR DELETE ON mes.receta_condicion FOR EACH ROW EXECUTE FUNCTION mes.regla_receta_fase();
GRANT SELECT, INSERT ON mes.receta_condicion TO mes_app;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('desviacion_dosis_pct', 1, 10, 'Diferencia frente a la dosis de la receta desde la que se señala el consumo. No retiene');

-- ───────── la lista de correcciones ─────────
CREATE OR REPLACE FUNCTION mes.texto_medida(variable text, valor numeric) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE variable
        WHEN 'alcohol_estable' THEN CASE WHEN valor = 1 THEN 'estable' ELSE 'inestable' END
        WHEN 'antibioticos_positivo' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'adulteracion_positiva' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'elasticidad' THEN CASE WHEN valor = 1 THEN 'satisfactoria' ELSE 'no satisfactoria' END
        ELSE replace(valor::text, '.', ',') END
$$;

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
                WHEN 'proteina_tina' THEN 'Proteína de la leche en la tina' WHEN 'salida_silo' THEN 'Salida del silo'
                ELSE coalesce((SELECT c.nombre FROM mes.receta_condicion c JOIN mes.receta_control k ON k.receta = c.receta AND k.version = c.version
                               WHERE k.unidad = n.unidad AND c.codigo = n.variable LIMIT 1), n.variable) END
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
                THEN CASE WHEN g.unidad_medida = 'L' THEN 'Litros de ' ELSE 'Cantidad' || coalesce(' (' || g.unidad_medida || ')', '') || ' de ' END
                     || g.desde || ' en ' || g.hacia || ': antes ' || coalesce(replace(g.cantidad::text, '.', ','), 'sin anotar')
                ELSE 'Se quitó que ' || g.hacia || ' venía de ' || g.desde || coalesce(' (' || g.cantidad || ' ' || g.unidad_medida || ')', '') END,
           a.motivo
    FROM mes.anulacion_genealogia a JOIN mes.genealogia g ON g.num = a.genealogia
    UNION ALL
    SELECT a.en, d.unidad::text, NULL, a.persona,
           'Despacho ' || d.remision || ' a ' || d.cliente || ', ' || d.cantidad || ' piezas: ' ||
           coalesce((SELECT 'quedó ' || n.remision || ' a ' || n.cliente || ', ' || n.cantidad || ' piezas' FROM mes.despacho n WHERE n.reemplaza = d.num), 'anulado'),
           a.motivo
    FROM mes.anulacion_despacho a JOIN mes.despacho d ON d.num = a.despacho;

INSERT INTO mes.esquema_version (version) VALUES (10);
