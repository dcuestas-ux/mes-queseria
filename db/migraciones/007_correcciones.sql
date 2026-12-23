-- Versión 7: corregir un dato mal escrito. Nada se borra: queda lo de antes, lo nuevo, quién, cuándo y por qué.
-- Reglas de fondo:
--   · lo que decide la calidad (controles, pasteurización, vencimiento y DE QUÉ está hecho un lote) solo lo corrige Calidad;
--   · lo demás (horas, litros recibidos, referencias, queso obtenido y despachos), Calidad o la jefatura de quesería;
--   · corregir nunca levanta una retención.

-- ───────── datos de una unidad: ruta o lote del proveedor, cantidad, vencimiento y hora ─────────
CREATE TABLE mes.correccion (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad  mes.codigo NOT NULL REFERENCES mes.unidad,
    campo   text NOT NULL CHECK (campo IN ('referencia', 'cantidad', 'vence', 'creada_en')),
    antes   text NOT NULL,
    despues text NOT NULL,
    motivo  text NOT NULL CHECK (length(trim(motivo)) >= 5),
    persona int NOT NULL REFERENCES mes.persona,
    en      timestamptz NOT NULL DEFAULT now(),
    CHECK (antes <> despues)
);

-- partida_origen ya no tiene candado propio: la aplicación no tiene permiso de cambiarla; solo la función de abajo
DROP TRIGGER historia_fija ON mes.partida_origen;

-- La aplicación solo puede completar las piezas que faltaban. Los demás cambios entran por mes.corregir_unidad.
CREATE OR REPLACE FUNCTION mes.regla_cantidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF current_user = 'mes_app' AND (OLD.cantidad IS NOT NULL OR to_jsonb(NEW) - 'cantidad' <> to_jsonb(OLD) - 'cantidad') THEN
        RAISE EXCEPTION 'De la unidad % solo se puede completar la cantidad que faltaba', OLD.id;
    END IF;
    RETURN NEW;
END $$;

-- Corre con los permisos del dueño: es la ÚNICA puerta para cambiar estos datos, y siempre deja lo de antes.
CREATE FUNCTION mes.corregir_unidad(u text, que text, nuevo text, porque text, quien int) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE fila mes.unidad%ROWTYPE; viejo text;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO fila FROM mes.unidad WHERE id::text = u;
    IF NOT FOUND OR fila.tipo NOT IN ('PARTIDA', 'LOTE_MATERIAL') THEN
        RAISE EXCEPTION 'Solo se corrigen así las partidas y los lotes de tina';
    END IF;
    IF NOT (mes.tiene_rol(quien, 'CA') OR (que <> 'vence' AND mes.tiene_rol(quien, 'JQ'))) THEN
        RAISE EXCEPTION '%', CASE WHEN que = 'vence' THEN 'El vencimiento solo lo corrige Calidad' ELSE 'Esto solo lo corrigen Calidad o la jefatura' END;
    END IF;
    IF nuevo IS NULL OR length(trim(nuevo)) = 0 THEN RAISE EXCEPTION 'Falta el dato nuevo'; END IF;
    IF que = 'referencia' THEN
        SELECT referencia INTO viejo FROM mes.partida_origen WHERE unidad = fila.id;
        UPDATE mes.partida_origen SET referencia = nuevo WHERE unidad = fila.id;
    ELSIF que = 'cantidad' AND fila.tipo = 'PARTIDA' THEN
        viejo := fila.cantidad::text;
        UPDATE mes.unidad SET cantidad = nuevo::numeric WHERE id = fila.id;
    ELSIF que = 'vence' AND fila.tipo = 'PARTIDA' THEN
        viejo := fila.vence::text;
        UPDATE mes.unidad SET vence = nuevo::date WHERE id = fila.id;
    ELSIF que = 'creada_en' THEN
        viejo := to_char(fila.creada_en AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI');
        UPDATE mes.unidad SET creada_en = nuevo::timestamptz WHERE id = fila.id;
        nuevo := to_char(nuevo::timestamptz AT TIME ZONE 'America/Bogota', 'YYYY-MM-DD HH24:MI');
    ELSE
        RAISE EXCEPTION 'Ese dato no se puede corregir';
    END IF;
    IF viejo IS NULL THEN RAISE EXCEPTION 'Esa unidad no tiene ese dato'; END IF;
    INSERT INTO mes.correccion (unidad, campo, antes, despues, motivo, persona) VALUES (fila.id, que, viejo, nuevo, porque, quien);
END $$;

-- ───────── controles y medidas ─────────
ALTER TABLE mes.lectura
    ADD COLUMN corrige bigint REFERENCES mes.lectura,
    ADD COLUMN motivo text,
    ADD COLUMN registrado timestamptz DEFAULT now(),
    ADD CONSTRAINT correccion_con_motivo CHECK (corrige IS NULL OR (persona IS NOT NULL AND length(trim(coalesce(motivo, ''))) >= 5));
CREATE UNIQUE INDEX lectura_una_correccion ON mes.lectura (corrige) WHERE corrige IS NOT NULL;
CREATE VIEW mes.lectura_vigente AS SELECT l.* FROM mes.lectura l WHERE NOT EXISTS (SELECT 1 FROM mes.lectura x WHERE x.corrige = l.num);

CREATE FUNCTION mes.regla_correccion_lectura() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM mes.lectura o WHERE o.num = NEW.corrige AND o.unidad IS NOT DISTINCT FROM NEW.unidad AND o.variable = NEW.variable) THEN
        RAISE EXCEPTION 'Una corrección debe ser del mismo dato de la misma unidad';
    END IF;
    IF NOT (mes.tiene_rol(NEW.persona, 'CA') OR (NEW.variable IN ('queso_obtenido', 'humedad_queso') AND mes.tiene_rol(NEW.persona, 'JQ'))) THEN
        RAISE EXCEPTION 'Ese control solo lo corrige Calidad';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_correccion BEFORE INSERT ON mes.lectura FOR EACH ROW WHEN (NEW.corrige IS NOT NULL) EXECUTE FUNCTION mes.regla_correccion_lectura();

-- ───────── horas de los pasos ─────────
CREATE UNIQUE INDEX fase_una_correccion ON mes.lote_fase (corrige) WHERE corrige IS NOT NULL;
-- una corrección sin ninguna hora significa «ese paso no se había hecho»
CREATE OR REPLACE VIEW mes.fase_vigente AS
    SELECT f.* FROM mes.lote_fase f
    WHERE NOT EXISTS (SELECT 1 FROM mes.lote_fase x WHERE x.corrige = f.num) AND NOT (f.inicio IS NULL AND f.fin IS NULL);

CREATE FUNCTION mes.regla_correccion_fase() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE viejo mes.lote_fase%ROWTYPE;
BEGIN
    SELECT * INTO viejo FROM mes.lote_fase WHERE num = NEW.corrige;
    IF viejo.unidad IS DISTINCT FROM NEW.unidad OR viejo.fase IS DISTINCT FROM NEW.fase THEN
        RAISE EXCEPTION 'Una corrección debe ser del mismo paso del mismo lote';
    END IF;
    -- terminar un paso en curso es lo normal; cambiar una hora ya escrita es corregir
    IF NOT (viejo.fin IS NULL AND NEW.fin IS NOT NULL AND NEW.inicio IS NOT DISTINCT FROM viejo.inicio)
       AND (NEW.persona IS NULL OR NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ'))) THEN
        RAISE EXCEPTION 'Las horas ya anotadas solo las corrigen Calidad o la jefatura';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla_correccion BEFORE INSERT ON mes.lote_fase FOR EACH ROW WHEN (NEW.corrige IS NOT NULL) EXECUTE FUNCTION mes.regla_correccion_fase();

-- ───────── de qué está hecho un lote ─────────
CREATE TABLE mes.anulacion_genealogia (
    genealogia bigint PRIMARY KEY REFERENCES mes.genealogia,
    motivo     text NOT NULL CHECK (length(trim(motivo)) >= 5),
    persona    int NOT NULL REFERENCES mes.persona,
    en         timestamptz NOT NULL DEFAULT now()
);
CREATE VIEW mes.genealogia_vigente AS
    SELECT g.* FROM mes.genealogia g WHERE NOT EXISTS (SELECT 1 FROM mes.anulacion_genealogia a WHERE a.genealogia = g.num);

CREATE FUNCTION mes.regla_anular_union() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF NOT mes.tiene_rol(NEW.persona, 'CA') THEN
        RAISE EXCEPTION 'De qué está hecho un lote solo lo corrige Calidad';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.anulacion_genealogia FOR EACH ROW EXECUTE FUNCTION mes.regla_anular_union();

-- Se revisa al FINAL de la operación: si la unión se volvió a anotar (solo cambiaron los litros), no pasa nada.
-- Si de verdad se quitó: lo que estaba liberado vuelve a retenido; y si lo que se quitó tenía algo retenido,
-- el lote que lo recibía queda retenido aunque no estuviera liberado. Quitar una unión nunca destraba solo.
CREATE FUNCTION mes.efecto_anular_union() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE g mes.genealogia%ROWTYPE; bloqueaba boolean; x record;
BEGIN
    SELECT * INTO g FROM mes.genealogia WHERE num = NEW.genealogia;
    IF EXISTS (SELECT 1 FROM mes.genealogia_vigente v WHERE v.desde = g.desde AND v.hacia = g.hacia) THEN RETURN NULL; END IF;
    bloqueaba := EXISTS (SELECT 1 FROM (SELECT g.desde::text AS u UNION SELECT a.unidad FROM mes.atras(g.desde) a) y
                         WHERE mes.impedimento(y.u) IS NOT NULL);
    FOR x IN SELECT y.u, e.estado FROM (SELECT g.hacia::text AS u UNION SELECT a.unidad FROM mes.adelante(g.hacia) a) y
             LEFT JOIN mes.estado_calidad e ON e.unidad::text = y.u LOOP
        IF x.estado IN ('LIBERADO', 'CONCESION') OR (bloqueaba AND x.u = g.hacia::text AND x.estado IS DISTINCT FROM 'RETENIDO'
                                                     AND x.estado IS DISTINCT FROM 'DESTRUIDO') THEN
            INSERT INTO mes.decision_calidad (unidad, estado, motivo, automatica)
            VALUES (x.u, 'RETENIDO', format('Corrección: se quitó que %s venía de %s. Calidad debe revisarlo', g.hacia, g.desde), true);
        END IF;
    END LOOP;
    RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER efecto AFTER INSERT ON mes.anulacion_genealogia DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION mes.efecto_anular_union();

CREATE OR REPLACE FUNCTION mes.atras(u text) RETURNS TABLE (unidad text) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    WITH RECURSIVE r(x) AS (
        SELECT g.desde::text FROM mes.genealogia_vigente g WHERE g.hacia::text = u
        UNION
        SELECT g.desde::text FROM mes.genealogia_vigente g JOIN r ON g.hacia::text = r.x
    ) SELECT x FROM r WHERE x <> u
$$;
CREATE OR REPLACE FUNCTION mes.adelante(u text) RETURNS TABLE (unidad text) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    WITH RECURSIVE r(x) AS (
        SELECT g.hacia::text FROM mes.genealogia_vigente g WHERE g.desde::text = u
        UNION
        SELECT g.hacia::text FROM mes.genealogia_vigente g JOIN r ON g.desde::text = r.x
    ) SELECT x FROM r WHERE x <> u
$$;
CREATE OR REPLACE VIEW mes.consumo_no_permitido AS
    SELECT g.desde, g.hacia, mes.impedimento(g.desde) AS porque, g.en
    FROM mes.genealogia_vigente g WHERE mes.impedimento(g.desde) IS NOT NULL;

-- ───────── despachos ─────────
CREATE TABLE mes.anulacion_despacho (
    despacho bigint PRIMARY KEY REFERENCES mes.despacho,
    motivo   text NOT NULL CHECK (length(trim(motivo)) >= 5),
    persona  int NOT NULL REFERENCES mes.persona,
    en       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE mes.despacho ADD COLUMN reemplaza bigint UNIQUE REFERENCES mes.despacho;
CREATE VIEW mes.despacho_vigente AS
    SELECT d.* FROM mes.despacho d WHERE NOT EXISTS (SELECT 1 FROM mes.anulacion_despacho a WHERE a.despacho = d.num);

CREATE FUNCTION mes.regla_anular_despacho() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ')) THEN
        RAISE EXCEPTION 'Un despacho solo lo corrigen Calidad o la jefatura';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.anulacion_despacho FOR EACH ROW EXECUTE FUNCTION mes.regla_anular_despacho();

CREATE OR REPLACE FUNCTION mes.regla_despacho() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE u mes.unidad%ROWTYPE; actual text; malo record; viejo mes.despacho%ROWTYPE;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO u FROM mes.unidad WHERE id = NEW.unidad;
    IF u.tipo <> 'LOTE_PRODUCTO' THEN
        RAISE EXCEPTION 'Solo se despachan lotes de producto empacado';
    END IF;
    -- Corregir un despacho que ya salió: se puede aunque el lote se haya retenido después (la verdad hay que poder
    -- anotarla), pero solo en la MISMA operación que anula el anterior, del mismo lote y sin subir las piezas.
    IF NEW.reemplaza IS NOT NULL THEN
        SELECT d.* INTO viejo FROM mes.despacho d JOIN mes.anulacion_despacho a ON a.despacho = d.num
         WHERE d.num = NEW.reemplaza AND a.en = now();
        IF NOT FOUND OR viejo.unidad <> NEW.unidad OR NOT (mes.tiene_rol(NEW.persona, 'CA') OR mes.tiene_rol(NEW.persona, 'JQ')) THEN
            RAISE EXCEPTION 'Ese reemplazo de despacho no es válido';
        END IF;
        IF NEW.cantidad <= viejo.cantidad THEN RETURN NEW; END IF;
    END IF;
    SELECT estado INTO actual FROM mes.estado_calidad WHERE unidad = NEW.unidad;
    IF actual IS NULL OR actual NOT IN ('LIBERADO', 'CONCESION') THEN
        RAISE EXCEPTION 'No se puede despachar %: Calidad no lo ha liberado (estado: %)', NEW.unidad, coalesce(actual, 'sin decisión');
    END IF;
    IF u.vence IS NOT NULL AND u.vence < (NEW.en AT TIME ZONE 'America/Bogota')::date THEN
        RAISE EXCEPTION 'No se puede despachar %: está vencido', NEW.unidad;
    END IF;
    SELECT x.unidad, mes.impedimento(x.unidad) AS porque INTO malo
      FROM (SELECT NEW.unidad::text AS unidad UNION SELECT a.unidad FROM mes.atras(NEW.unidad) a) x
     WHERE mes.impedimento(x.unidad) IS NOT NULL LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION 'No se puede despachar %: % %', NEW.unidad, malo.unidad, malo.porque;
    END IF;
    RETURN NEW;
END $$;

-- ───────── todo lo corregido, en una sola lista ─────────
CREATE FUNCTION mes.texto_medida(variable text, valor numeric) RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE variable
        WHEN 'alcohol_estable' THEN CASE WHEN valor = 1 THEN 'estable' ELSE 'inestable' END
        WHEN 'antibioticos_positivo' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        WHEN 'adulteracion_positiva' THEN CASE WHEN valor = 1 THEN 'positivo' ELSE 'negativo' END
        ELSE replace(valor::text, '.', ',') END
$$;
GRANT EXECUTE ON FUNCTION mes.texto_medida(text, numeric) TO mes_app;

-- `otra` es la partida o el lote que se quitó: así al rastrear una leche se ve que alguna vez estuvo en un lote
CREATE VIEW mes.historial_correcciones AS
    SELECT c.en, c.unidad::text AS unidad, NULL::text AS otra, c.persona,
           CASE c.campo WHEN 'referencia' THEN 'Origen de la partida' WHEN 'cantidad' THEN 'Cantidad recibida'
                        WHEN 'vence' THEN 'Vencimiento' ELSE 'Hora' END || ': ' || c.antes || ' → ' || c.despues AS que, c.motivo
    FROM mes.correccion c
    UNION ALL
    SELECT n.registrado, n.unidad::text, NULL, n.persona,
           CASE n.variable WHEN 'temperatura_llegada' THEN 'Temperatura de llegada' WHEN 'acidez' THEN 'Acidez' WHEN 'densidad' THEN 'Densidad'
                WHEN 'grasa' THEN 'Grasa' WHEN 'proteina' THEN 'Proteína' WHEN 'alcohol_estable' THEN 'Prueba de alcohol'
                WHEN 'antibioticos_positivo' THEN 'Antibióticos' WHEN 'adulteracion_positiva' THEN 'Adulteración'
                WHEN 'pasteurizacion_temperatura' THEN 'Temperatura de pasteurización' WHEN 'pasteurizacion_retencion' THEN 'Segundos de pasteurización'
                WHEN 'queso_obtenido' THEN 'Kilos de queso' WHEN 'humedad_queso' THEN 'Humedad del queso' ELSE n.variable END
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
                THEN 'Litros de ' || g.desde || ' en ' || g.hacia || ': antes ' || g.cantidad
                ELSE 'Se quitó que ' || g.hacia || ' venía de ' || g.desde || coalesce(' (' || g.cantidad || ' ' || g.unidad_medida || ')', '') END,
           a.motivo
    FROM mes.anulacion_genealogia a JOIN mes.genealogia g ON g.num = a.genealogia
    UNION ALL
    SELECT a.en, d.unidad::text, NULL, a.persona,
           'Despacho ' || d.remision || ' a ' || d.cliente || ', ' || d.cantidad || ' piezas: ' ||
           coalesce((SELECT 'quedó ' || n.remision || ' a ' || n.cliente || ', ' || n.cantidad || ' piezas' FROM mes.despacho n WHERE n.reemplaza = d.num), 'anulado'),
           a.motivo
    FROM mes.anulacion_despacho a JOIN mes.despacho d ON d.num = a.despacho;

-- ───────── candados y permisos ─────────
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['correccion', 'anulacion_genealogia', 'anulacion_despacho'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
    END LOOP;
END $$;

REVOKE ALL ON FUNCTION mes.corregir_unidad(text, text, text, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mes.corregir_unidad(text, text, text, text, int) TO mes_app;
GRANT SELECT ON mes.correccion, mes.anulacion_genealogia, mes.anulacion_despacho, mes.lectura_vigente,
    mes.genealogia_vigente, mes.despacho_vigente, mes.historial_correcciones TO mes_app;
GRANT INSERT ON mes.anulacion_genealogia, mes.anulacion_despacho TO mes_app;

INSERT INTO mes.esquema_version (version) VALUES (7);
