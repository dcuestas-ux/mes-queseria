-- Versión 18: los precios del negocio. El 26-nov el dueño del MES indicó el libro donde están los precios: el modelo
-- financiero de la quesería (2026). Los once valores de arranque coinciden con los del libro; estaban marcados como
-- «supuestos». No se cambia ningún número ni se reescribe la historia: se AGREGA, aparte, de dónde sale cada uno.
CREATE TABLE mes.tarifa_respaldo (
    concepto     mes.codigo NOT NULL,
    version      int NOT NULL,
    calidad_dato text NOT NULL CHECK (calidad_dato IN ('MEDIDA', 'ESTANDAR', 'SUPUESTA')),
    fuente       text NOT NULL,
    registrada   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (concepto, version),
    FOREIGN KEY (concepto, version) REFERENCES mes.tarifa
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.tarifa_respaldo FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.tarifa_respaldo FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

-- Solo se respalda el valor de arranque que de verdad es el del libro: si no coincide, se queda como estaba
INSERT INTO mes.tarifa_respaldo (concepto, version, calidad_dato, fuente)
SELECT t.concepto, t.version, 'ESTANDAR', 'Modelo financiero de la quesería (2026) · ' || l.de
FROM (VALUES
    ('precio_Q1', 19500, 'precio de venta: Corabastos y mercado mayorista'),
    ('precio_Q2', 22000, 'precio de venta: Corabastos y mercado mayorista'),
    ('precio_Q3', 24000, 'precio de venta: Corabastos y mercado mayorista'),
    ('leche_planta', 1980, 'leche cruda pagada al productor'),
    ('insumos_empaque_Q1', 750, 'insumos y empaque por kilo'),
    ('insumos_empaque_Q2', 900, 'insumos y empaque por kilo'),
    ('insumos_empaque_Q3', 800, 'insumos y empaque por kilo'),
    ('empaque_fraccion_precio', 0.04, 'empaque del queso que deja de regalarse'),
    ('descuento_otro_canal', 0.30, 'descuento del queso que se coloca en otro canal'),
    ('operario_anual', 36000000, 'salario, prestaciones y aportes'),
    ('dias_operacion', 294, 'lunes a sábado menos festivos')
) AS l(concepto, valor, de)
JOIN mes.tarifa t ON t.concepto = l.concepto AND t.valor = l.valor
WHERE t.version = 1 AND t.persona IS NULL;

-- El libro también da el precio de la crema: con él, la crema que entra a una tina ya tiene cuánto cuesta
INSERT INTO mes.tarifa (concepto, version, valor, unidad, calidad_dato, fuente)
VALUES ('crema_venta', 1, 9000, '$/kg', 'ESTANDAR', 'Modelo financiero de la quesería (2026) · crema al 40 % a granel: lo que se deja de vender');

-- De aquí leen el MES y los informes: cada precio con su respaldo, si lo tiene
CREATE VIEW mes.tarifa_con_respaldo AS
SELECT t.concepto, t.version, t.valor, t.unidad, coalesce(r.calidad_dato, t.calidad_dato) AS calidad_dato,
       coalesce(r.fuente, t.fuente) AS fuente, t.registrada, t.persona
FROM mes.tarifa t LEFT JOIN mes.tarifa_respaldo r ON r.concepto = t.concepto AND r.version = t.version;

GRANT SELECT ON mes.tarifa_respaldo, mes.tarifa_con_respaldo TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (18);
