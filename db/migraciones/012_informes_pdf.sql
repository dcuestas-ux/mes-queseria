-- Versión 12: la copia del PDF de cada informe de turno, tal como lo generó el SCADA (el mismo que va en su correo).
-- Si un PDF llega distinto para el mismo turno, quedan los dos. Como el resto de la historia, no se cambia ni se borra.
CREATE TABLE mes.informe_pdf (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    turno     mes.codigo NOT NULL,
    huella    text NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
    contenido bytea NOT NULL CHECK (octet_length(contenido) BETWEEN 100 AND 10485760),
    fuente    text,
    simulado  boolean NOT NULL,
    recibido  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (turno, huella)
);
CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.informe_pdf FOR EACH ROW EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.informe_pdf FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar();
CREATE TRIGGER sin_simulados BEFORE INSERT ON mes.informe_pdf FOR EACH ROW EXECUTE FUNCTION mes.sin_simulados();
GRANT SELECT, INSERT ON mes.informe_pdf TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (12);
