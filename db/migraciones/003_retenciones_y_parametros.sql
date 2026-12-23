-- Versión 3 (fase 2): por qué retuvo el MES cada lote, y los umbrales como parámetros con versión.

-- Cada motivo se guarda UNA vez. Así, si Calidad libera sabiendo la razón, el MES no vuelve a retener por lo mismo;
-- y si llega una razón nueva (o la misma con otros datos), sí vuelve a retener.
CREATE TABLE mes.retencion_motivo (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad    mes.codigo NOT NULL REFERENCES mes.unidad,
    regla     text NOT NULL,
    turno     mes.codigo NOT NULL,
    evidencia text NOT NULL,
    texto     text NOT NULL,
    en        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (unidad, regla, turno, evidencia)
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.retencion_motivo FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.retencion_motivo FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

-- Umbrales de las reglas. Cambiar uno es agregar una versión (lo hace el administrador, no la aplicación).
CREATE TABLE mes.parametro (
    nombre         text NOT NULL,
    version        int NOT NULL CHECK (version > 0),
    valor          numeric NOT NULL,
    nota           text NOT NULL,
    registrado_por text NOT NULL DEFAULT current_user,
    registrado     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (nombre, version)
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.parametro FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.parametro FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('metal_detecciones_para_retener', 1, 1,
     'Detecciones de metal en un turno que bastan para retener lo producido en él. 1 = cualquiera. La confirma Calidad.');

INSERT INTO mes.tarifa (concepto, version, valor, unidad, calidad_dato, fuente)
VALUES ('empaque_fraccion_precio', 1, 0.04, 'fracción del precio', 'SUPUESTA', 'Modelo financiero del caso (Git)');

GRANT SELECT ON mes.retencion_motivo, mes.parametro TO mes_app;
GRANT INSERT ON mes.retencion_motivo TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (3);
