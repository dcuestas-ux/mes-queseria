-- Versión 5 (fase 3): por qué tardaron los lotes. La causa de cada paro usa mes.paro_clasificacion, que ya existía.

-- Lo que una persona explica de un lote que se salió de lo normal (T-02). No se edita: se agrega otra nota.
CREATE TABLE mes.explicacion_lote (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad  mes.codigo NOT NULL REFERENCES mes.unidad,
    texto   text NOT NULL CHECK (length(trim(texto)) >= 10),
    persona int NOT NULL REFERENCES mes.persona,
    en      timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.explicacion_lote FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.explicacion_lote FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();

INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('duracion_fuera_de_lo_normal_pct', 1, 15,
     'Un lote que tarde este % más que la mediana de los de su producto y tamaño pide explicación. De arranque, hasta tener línea base.'),
    ('paro_exige_causa_min', 1, 5, 'Todo paro más largo que esto necesita causa.');

GRANT SELECT, INSERT ON mes.explicacion_lote TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (5);
