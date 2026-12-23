-- Versión 6 (fase 4, primera parte): de la leche al queso empacado, para el campesino (Q1).
-- Receta y límites: README y desglose del proceso que están en Git. Los tiempos son referencias de diseño.

-- La receta de control: qué versión APROBADA se usó en cada lote de tina, dónde y con cuánta leche
CREATE TABLE mes.receta_control (
    unidad  mes.codigo PRIMARY KEY REFERENCES mes.unidad,
    receta  mes.codigo NOT NULL,
    version int NOT NULL,
    equipo  mes.codigo NOT NULL REFERENCES mes.equipo,
    litros  numeric NOT NULL CHECK (litros > 0),
    persona int NOT NULL REFERENCES mes.persona,
    en      timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (receta, version) REFERENCES mes.receta
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.receta_control FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.receta_control FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

CREATE FUNCTION mes.regla_receta_control() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM mes.receta r JOIN mes.unidad u ON u.id = NEW.unidad
                   WHERE r.id = NEW.receta AND r.version = NEW.version AND r.estado = 'aprobada' AND u.producto = r.producto) THEN
        RAISE EXCEPTION 'No se puede usar la receta % v%: no está aprobada para ese producto', NEW.receta, NEW.version;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.receta_control FOR EACH ROW EXECUTE FUNCTION mes.regla_receta_control();

-- De dónde vino una partida: la ruta o productor de la leche, el lote del proveedor de un insumo
CREATE TABLE mes.partida_origen (
    unidad     mes.codigo PRIMARY KEY REFERENCES mes.unidad,
    referencia text NOT NULL CHECK (length(trim(referencia)) >= 2)
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.partida_origen FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.partida_origen FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

-- Un lote empacado puede entrar a la base antes de terminar (si ya lo retuvieron). Sus piezas se completan
-- UNA vez al terminar; después ya no cambian.
CREATE FUNCTION mes.regla_cantidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF OLD.cantidad IS NOT NULL OR to_jsonb(NEW) - 'cantidad' <> to_jsonb(OLD) - 'cantidad' THEN
        RAISE EXCEPTION 'De la unidad % solo se puede completar la cantidad que faltaba', OLD.id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_cantidad BEFORE UPDATE ON mes.unidad FOR EACH ROW EXECUTE FUNCTION mes.regla_cantidad();

-- La fila vigente de cada fase: terminar una fase es agregar una fila que corrige a la de inicio
CREATE VIEW mes.fase_vigente AS
    SELECT f.* FROM mes.lote_fase f WHERE NOT EXISTS (SELECT 1 FROM mes.lote_fase x WHERE x.corrige = f.num);

INSERT INTO mes.material (id, nombre, unidad_medida) VALUES
    ('LECHE', 'Leche cruda', 'L'), ('CULTIVO_MESOFILO', 'Cultivo mesófilo de trabajo', 'L'),
    ('CACL2', 'Cloruro de calcio', 'g'), ('CUAJO', 'Cuajo 200 IMCU/mL', 'mL'), ('SAL', 'Sal', 'kg')
ON CONFLICT (id) DO NOTHING;

-- Pasos de la receta de campesino. Solo con tiempo estándar donde los documentos lo dan.
-- (Si la receta ya está aprobada no se toca: una aprobada no cambia.)
INSERT INTO mes.receta_fase (receta, version, orden, nombre, estandar_min)
SELECT 'RM-Q1', 3, v.orden, v.nombre, v.minutos
FROM (VALUES (1, 'Verificar la tina', NULL::numeric), (2, 'Cargar la leche', NULL), (3, 'Ajustar temperatura', NULL),
             (4, 'Dosificar', NULL), (5, 'Coagular y cortar', 35), (6, 'Lavar y salar', NULL),
             (7, 'Moldear y prensar', 80), (8, 'Desmoldar', 20), (9, 'Orear', 180)) AS v(orden, nombre, minutos)
WHERE EXISTS (SELECT 1 FROM mes.receta r WHERE r.id = 'RM-Q1' AND r.version = 3 AND r.estado = 'borrador')
ON CONFLICT DO NOTHING;

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('leche_temperatura_max_c', 1, 6, 'Temperatura de llegada (desglose del proceso 1.1.1)'),
    ('leche_acidez_min_pct', 1, 0.13, 'Acidez, % de ácido láctico (1.1.2)'),
    ('leche_acidez_max_pct', 1, 0.17, 'Acidez, % de ácido láctico (1.1.2)'),
    ('leche_densidad_min', 1, 1.030, 'Densidad (1.1.2)'),
    ('leche_densidad_max', 1, 1.033, 'Densidad (1.1.2)'),
    ('silo_max_h', 1, 24, 'Horas máximas de la leche en silo (1.2.2)'),
    ('pasteurizacion_min_c', 1, 72, 'Temperatura mínima de pasteurización (README 6.4)'),
    ('pasteurizacion_min_s', 1, 15, 'Segundos mínimos de retención (README 6.4)');

GRANT SELECT, INSERT ON mes.receta_control, mes.partida_origen TO mes_app;
GRANT UPDATE (cantidad) ON mes.unidad TO mes_app;
GRANT SELECT ON mes.fase_vigente TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (6);
