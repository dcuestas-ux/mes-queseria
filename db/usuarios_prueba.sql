-- Personas inventadas, SOLO para la base de pruebas: una por rol. En la base real no se crean.
INSERT INTO mes.persona (usuario, nombre) VALUES
    ('jq.prueba', 'Jefe de quesería de prueba'),
    ('op.prueba', 'Operador de prueba'),
    ('ca.prueba', 'Calidad de prueba'),
    ('mt.prueba', 'Mantenimiento de prueba'),
    ('co.prueba', 'Costos de prueba');
INSERT INTO mes.persona_rol (persona, rol)
    SELECT id, upper(split_part(usuario, '.', 1)) FROM mes.persona WHERE usuario LIKE '%.prueba';
