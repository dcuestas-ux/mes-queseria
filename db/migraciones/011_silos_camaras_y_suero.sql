-- Versión 11: los silos de leche y las cámaras de producto como depósitos, su temperatura, la limpieza de los demás
-- equipos y lo que se va en el suero.
-- Equipos y límites: desglose del proceso (1.2.2 y 6.1.1) y README que está en Git (5 y 6.1). Los documentos no dan
-- códigos para los silos ni para cada cámara: SILO-1, SILO-2, CAMARA-1 y CAMARA-2 los puse yo.

ALTER TABLE mes.equipo ADD COLUMN clase text CHECK (clase IN ('SILO', 'CAMARA'));
ALTER TABLE mes.equipo ADD COLUMN capacidad numeric CHECK (capacidad > 0);

INSERT INTO mes.equipo (id, nombre, nivel, padre, clase, capacidad) VALUES
    ('SILO-1', 'Silo de leche 1', 'UNIDAD', 'PROCESO', 'SILO', 15000), ('SILO-2', 'Silo de leche 2', 'UNIDAD', 'PROCESO', 'SILO', 15000),
    ('CAMARA-1', 'Cámara de producto terminado 1', 'UNIDAD', 'CA-321', 'CAMARA', NULL),
    ('CAMARA-2', 'Cámara de producto terminado 2', 'UNIDAD', 'CA-321', 'CAMARA', NULL),
    ('HX-104', 'Pasteurizador', 'UNIDAD', 'PROCESO', NULL, NULL), ('AC-312', 'Mesas de acidificación (mozzarella)', 'UNIDAD', 'PROCESO', NULL, NULL)
ON CONFLICT (id) DO NOTHING;
UPDATE mes.equipo SET nombre = 'Mesas de acidificación (doble crema)' WHERE id = 'AC-311';

-- Dónde está una partida de leche (silo) o un lote empacado (cámara). Vale la última; una mal anotada se corrige
-- con otra fila. «equipo» vacío en una corrección = no estaba en ninguno.
CREATE TABLE mes.ubicacion (
    num        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad     mes.codigo NOT NULL REFERENCES mes.unidad,
    equipo     mes.codigo REFERENCES mes.equipo,
    en         timestamptz NOT NULL,
    persona    int NOT NULL REFERENCES mes.persona,
    origen     mes.origen_dato NOT NULL,
    corrige    bigint REFERENCES mes.ubicacion,
    motivo     text,
    registrado timestamptz NOT NULL DEFAULT now(),
    CHECK (corrige IS NULL OR length(trim(coalesce(motivo, ''))) > 0),
    CHECK (equipo IS NOT NULL OR corrige IS NOT NULL)
);
CREATE INDEX ON mes.ubicacion (unidad, num);
CREATE UNIQUE INDEX ON mes.ubicacion (corrige) WHERE corrige IS NOT NULL;

CREATE FUNCTION mes.regla_ubicacion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE k text; u mes.unidad%ROWTYPE; viejo mes.ubicacion%ROWTYPE;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO u FROM mes.unidad WHERE id = NEW.unidad;
    IF NEW.equipo IS NOT NULL THEN
        SELECT clase INTO k FROM mes.equipo WHERE id = NEW.equipo;
        IF k IS NULL THEN RAISE EXCEPTION 'En % no se guardan lotes', NEW.equipo; END IF;
        IF k = 'SILO' AND NOT coalesce(u.tipo = 'PARTIDA' AND u.material = 'LECHE', false) THEN
            RAISE EXCEPTION 'A un silo solo entra leche';
        END IF;
        IF k = 'CAMARA' AND u.tipo <> 'LOTE_PRODUCTO' THEN
            RAISE EXCEPTION 'A una cámara de producto solo entran lotes empacados';
        END IF;
    END IF;
    IF NEW.corrige IS NOT NULL THEN
        SELECT * INTO viejo FROM mes.ubicacion WHERE num = NEW.corrige;
        IF viejo.unidad <> NEW.unidad THEN RAISE EXCEPTION 'Esa corrección es de otro lote'; END IF;
        IF NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ')) THEN
            RAISE EXCEPTION 'Esto solo lo corrigen Calidad o la jefatura';
        END IF;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.ubicacion FOR EACH ROW EXECUTE FUNCTION mes.regla_ubicacion();

CREATE VIEW mes.ubicacion_vigente AS
    SELECT u.* FROM mes.ubicacion u WHERE NOT EXISTS (SELECT 1 FROM mes.ubicacion x WHERE x.corrige = u.num);

-- De qué silo se sacó la leche de un lote de tina. De qué partidas era queda en la genealogía, repartida según
-- lo que había de cada una en el silo: ahí la leche está mezclada.
CREATE TABLE mes.carga_silo (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad  mes.codigo NOT NULL REFERENCES mes.unidad,
    silo    mes.codigo NOT NULL REFERENCES mes.equipo,
    litros  numeric NOT NULL CHECK (litros > 0),
    persona int NOT NULL REFERENCES mes.persona,
    origen  mes.origen_dato NOT NULL,
    en      timestamptz NOT NULL
);
CREATE INDEX ON mes.carga_silo (silo, en);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ubicacion', 'carga_silo'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER sin_simulados BEFORE INSERT ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.sin_simulados()', t);
    END LOOP;
END $$;

GRANT SELECT, INSERT ON mes.ubicacion, mes.carga_silo TO mes_app;
GRANT SELECT ON mes.ubicacion_vigente TO mes_app;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('silo_temp_max_c', 1, 4, 'Temperatura máxima de la leche en el silo (desglose del proceso 1.2.2)'),
    ('camara_temp_min_c', 1, 2, 'Cámaras de producto terminado (desglose 6.1.1 y README 6.4)'),
    ('camara_temp_max_c', 1, 4, 'Cámaras de producto terminado (desglose 6.1.1 y README 6.4)');

-- ───────── la lista de correcciones ─────────
CREATE OR REPLACE FUNCTION mes.texto_medida(variable text, valor numeric) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE variable
        WHEN 'alcohol_estable' THEN CASE WHEN valor = 1 THEN 'estable' ELSE 'inestable' END
        WHEN 'antibioticos_positivo' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'adulteracion_positiva' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'elasticidad' THEN CASE WHEN valor = 1 THEN 'satisfactoria' ELSE 'no satisfactoria' END
        WHEN 'suero_destino' THEN CASE valor WHEN 1 THEN 'porcicultores, sin enfriar' WHEN 2 THEN 'venta, enfriado' ELSE 'otro destino' END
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
                WHEN 'pasteurizacion_fin' THEN 'Fin de la pasteurización'
                WHEN 'suero_kg' THEN 'Kilos de suero' WHEN 'suero_grasa' THEN 'Grasa del suero' WHEN 'suero_proteina' THEN 'Proteína del suero'
                WHEN 'suero_destino' THEN 'Destino del suero'
                ELSE coalesce((SELECT c.nombre FROM mes.receta_condicion c JOIN mes.receta_control k ON k.receta = c.receta AND k.version = c.version
                               WHERE k.unidad = n.unidad AND c.codigo = n.variable LIMIT 1), n.variable) END
           || ': ' || CASE WHEN n.variable IN ('salida_silo', 'pasteurizacion_fin')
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
    FROM mes.anulacion_despacho a JOIN mes.despacho d ON d.num = a.despacho
    UNION ALL
    SELECT n.registrado, n.unidad::text, NULL, n.persona,
           'Dónde se guardó: ' || o.equipo::text || ' → ' || coalesce(n.equipo::text, 'en ninguno'), n.motivo
    FROM mes.ubicacion n JOIN mes.ubicacion o ON o.num = n.corrige;

INSERT INTO mes.esquema_version (version) VALUES (11);
