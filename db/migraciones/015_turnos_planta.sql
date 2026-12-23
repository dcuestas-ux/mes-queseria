-- Versión 15: lo que necesita el informe del mes. Los turnos salen de los documentos del proyecto; los otros dos
-- números son de arranque y los puede cambiar quien corresponda agregando una versión nueva del parámetro.
INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES
    ('turnos_por_dia', 1, 2, 'Turnos esperados cada día de lunes a sábado. Fuentes: SCADA docs/Cumplimiento_ISA.md (2 turnos, ventana de 14 h) y modelo financiero (lunes a sábado, dos turnos). Falta confirmarlo.'),
    ('turno_max_h', 1, 7, 'Duración máxima de un turno: 42 h semanales (Ley 2101 de 2021) repartidas en 6 días. Fuente: SCADA docs/Cumplimiento_ISA.md.'),
    ('vence_pronto_dias', 1, 7, 'Lo disponible que vence en estos días o menos se señala para despacharlo primero. Valor de arranque.'),
    ('insumo_cobertura_min_dias', 1, 15, 'Un insumo que alcance para menos días de producción se señala para reponerlo. Supuesto: lo define Compras.');

INSERT INTO mes.esquema_version (version) VALUES (15);
