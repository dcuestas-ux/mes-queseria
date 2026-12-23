-- MES de la quesería · base de datos de toda la quesería (versión 1)
-- La aplica db/crear_bases.ps1 con el usuario administrador, en una sola transacción.
-- La aplicación entra como «mes_app», que NO es dueña de nada: no puede cambiar reglas, roles ni borrar historia.
--
-- Qué hace cumplir la base (aunque la pantalla tuviera un error):
--   · la historia no se modifica ni se borra: se corrige con un registro nuevo
--   · la base «real» no admite datos simulados
--   · solo Calidad libera o dispone, y una retención no se levanta sola
--   · no se despacha un lote sin liberar, ni uno que venga de algo retenido, destruido, devuelto o vencido
--   · cada rechazo solo admite los destinos de su causa
--   · ninguna orden queda «HECHA» sin que lo diga el equipo o una persona
-- Límite: la base confía en que la aplicación diga la verdad sobre QUIÉN es la persona (el inicio de sesión es de la aplicación).

CREATE SCHEMA mes;

CREATE TABLE mes.esquema_version (version int PRIMARY KEY, aplicada timestamptz NOT NULL DEFAULT now());
INSERT INTO mes.esquema_version (version) VALUES (1);

-- Qué base es esta. Lo escribe el programa que la crea y la aplicación solo lo lee.
CREATE TABLE mes.entorno (
    unico  boolean PRIMARY KEY DEFAULT true CHECK (unico),
    nombre text NOT NULL CHECK (nombre IN ('pruebas', 'real'))
);

CREATE DOMAIN mes.codigo AS text CHECK (VALUE ~ '^[A-Za-z0-9_.\-]{1,60}$');
CREATE DOMAIN mes.origen_dato AS text CHECK (VALUE IN ('SCADA', 'PERSONA', 'SIMULADO', 'CALCULADO'));

-- ───────────────────────── Personas ─────────────────────────
CREATE TABLE mes.rol (codigo text PRIMARY KEY, nombre text NOT NULL);
CREATE TABLE mes.persona (
    id      int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usuario text NOT NULL UNIQUE,
    nombre  text NOT NULL,
    activo  boolean NOT NULL DEFAULT true
);
CREATE TABLE mes.persona_rol (
    persona int  NOT NULL REFERENCES mes.persona,
    rol     text NOT NULL REFERENCES mes.rol,
    PRIMARY KEY (persona, rol)
);

-- ───────────────────────── Definiciones (ISA-88 / ISA-95) ─────────────────────────
CREATE TABLE mes.producto (
    id               mes.codigo PRIMARY KEY,
    nombre           text NOT NULL,
    peso_declarado_g numeric NOT NULL CHECK (peso_declarado_g > 0)
);

-- Los tres límites de peso, con versión. Cambiarlos es agregar una versión.
CREATE TABLE mes.especificacion_peso (
    producto           mes.codigo NOT NULL REFERENCES mes.producto,
    version            int NOT NULL CHECK (version > 0),
    rechazo_linea_g    numeric NOT NULL,   -- cada pieza bajo este peso se expulsa
    promedio_lote_min_g numeric NOT NULL,  -- promedio mínimo de las aceptadas para liberar
    legal_t1_g         numeric NOT NULL,   -- máximo legal_t1_max_pct % de piezas bajo este peso
    legal_t1_max_pct   numeric NOT NULL CHECK (legal_t1_max_pct >= 0),
    legal_t2_g         numeric NOT NULL,   -- ninguna pieza bajo este peso
    tara_g             numeric NOT NULL DEFAULT 0 CHECK (tara_g >= 0),
    registrada_por     text NOT NULL DEFAULT current_user,
    vigente_desde      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (producto, version),
    CHECK (legal_t2_g < legal_t1_g AND legal_t1_g <= rechazo_linea_g AND rechazo_linea_g <= promedio_lote_min_g)
);

CREATE TABLE mes.material (
    id             mes.codigo PRIMARY KEY,
    nombre         text NOT NULL,
    unidad_medida  text NOT NULL
);

-- Modelo físico: planta → área → celda → unidad o equipo
CREATE TABLE mes.equipo (
    id     mes.codigo PRIMARY KEY,
    nombre text NOT NULL,
    nivel  text NOT NULL CHECK (nivel IN ('PLANTA', 'AREA', 'CELDA', 'UNIDAD', 'EQUIPO')),
    padre  mes.codigo REFERENCES mes.equipo
);

-- Receta maestra con versión. Una versión aprobada ya no se cambia: se crea otra.
CREATE TABLE mes.receta (
    id               mes.codigo NOT NULL,
    version          int NOT NULL CHECK (version > 0),
    producto         mes.codigo NOT NULL REFERENCES mes.producto,
    estado           text NOT NULL DEFAULT 'borrador' CHECK (estado IN ('borrador', 'aprobada', 'retirada')),
    litros_por_lote  numeric CHECK (litros_por_lote > 0),
    piezas_esperadas int CHECK (piezas_esperadas > 0),
    aprobada_por     int REFERENCES mes.persona,
    aprobada_en      timestamptz,
    PRIMARY KEY (id, version),
    CHECK (estado = 'borrador' OR (aprobada_por IS NOT NULL AND aprobada_en IS NOT NULL))
);
CREATE TABLE mes.receta_fase (
    receta       mes.codigo NOT NULL,
    version      int NOT NULL,
    orden        int NOT NULL,
    nombre       text NOT NULL,
    estandar_min numeric CHECK (estandar_min >= 0),
    PRIMARY KEY (receta, version, orden),
    FOREIGN KEY (receta, version) REFERENCES mes.receta
);

CREATE TABLE mes.tarifa (
    concepto     mes.codigo NOT NULL,
    version      int NOT NULL CHECK (version > 0),
    valor        numeric NOT NULL,
    unidad       text NOT NULL,
    calidad_dato text NOT NULL CHECK (calidad_dato IN ('MEDIDA', 'ESTANDAR', 'SUPUESTA')),
    fuente       text NOT NULL,
    registrada   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (concepto, version)
);

-- ───────────────────────── Órdenes y lotes ─────────────────────────
CREATE TABLE mes.orden (
    id             mes.codigo PRIMARY KEY,
    producto       mes.codigo NOT NULL REFERENCES mes.producto,
    linea          text NOT NULL DEFAULT 'E16',
    receta         mes.codigo NOT NULL,
    receta_version int NOT NULL,
    estado         text NOT NULL DEFAULT 'PLANEADA' CHECK (estado IN
        ('PLANEADA', 'LIBERADA', 'EN_CURSO', 'CUMPLIDA', 'COMPLETADA', 'CERRADA_INCOMPLETA', 'RETIRADA', 'REEMPLAZADA')),
    inicio_prog    timestamptz,
    fin_prog       timestamptz,
    prioridad      int NOT NULL DEFAULT 5 CHECK (prioridad BETWEEN 1 AND 9),
    FOREIGN KEY (receta, receta_version) REFERENCES mes.receta,
    CHECK (inicio_prog IS NULL OR fin_prog IS NULL OR fin_prog > inicio_prog)
);

-- Lo que se puede rastrear: partida (leche, insumo), lote de material (queso), lote empacado y caja
CREATE TABLE mes.unidad (
    id            mes.codigo PRIMARY KEY,
    tipo          text NOT NULL CHECK (tipo IN ('PARTIDA', 'LOTE_MATERIAL', 'LOTE_PRODUCTO', 'CAJA')),
    material      mes.codigo REFERENCES mes.material,
    producto      mes.codigo REFERENCES mes.producto,
    cantidad      numeric CHECK (cantidad >= 0),
    unidad_medida text,
    equipo        mes.codigo REFERENCES mes.equipo,
    orden         mes.codigo REFERENCES mes.orden,
    vence         date,
    origen        mes.origen_dato NOT NULL,
    creada_en     timestamptz NOT NULL DEFAULT now()
);

-- El lote programado (meta en piezas) no es el lote de material (el queso que existe): se relacionan
CREATE TABLE mes.lote_programado (
    id     mes.codigo PRIMARY KEY,
    orden  mes.codigo NOT NULL REFERENCES mes.orden,
    piezas int NOT NULL CHECK (piezas > 0)
);
CREATE TABLE mes.lote_programado_material (
    lote_programado mes.codigo NOT NULL REFERENCES mes.lote_programado,
    unidad          mes.codigo NOT NULL REFERENCES mes.unidad,
    PRIMARY KEY (lote_programado, unidad)
);

-- Genealogía: de qué salió cada cosa. Son HECHOS: siempre se pueden anotar (también desde el papel).
-- Si algo no debía usarse, aparece en la vista mes.consumo_no_permitido y bloquea el despacho.
CREATE TABLE mes.genealogia (
    num            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    desde          mes.codigo NOT NULL REFERENCES mes.unidad,
    hacia          mes.codigo NOT NULL REFERENCES mes.unidad,
    cantidad       numeric CHECK (cantidad >= 0),
    unidad_medida  text,
    registrado_por int REFERENCES mes.persona,
    origen         mes.origen_dato NOT NULL,
    en             timestamptz NOT NULL DEFAULT now(),
    CHECK (desde <> hacia)
);
CREATE INDEX ON mes.genealogia (desde);
CREATE INDEX ON mes.genealogia (hacia);

-- ───────────────────────── Ejecución y datos ─────────────────────────
CREATE TABLE mes.lote_fase (
    num               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad            mes.codigo NOT NULL REFERENCES mes.unidad,
    fase              text NOT NULL,
    inicio            timestamptz,
    fin               timestamptz,
    equipo            mes.codigo REFERENCES mes.equipo,
    persona           int REFERENCES mes.persona,
    origen            mes.origen_dato NOT NULL,
    en_papel          boolean NOT NULL DEFAULT false,
    corrige           bigint REFERENCES mes.lote_fase,
    motivo_correccion text,
    registrado        timestamptz NOT NULL DEFAULT now(),
    CHECK (fin IS NULL OR inicio IS NULL OR fin >= inicio),
    CHECK (corrige IS NULL OR length(trim(coalesce(motivo_correccion, ''))) > 0),
    CHECK (NOT en_papel OR length(trim(coalesce(motivo_correccion, ''))) > 0)
);

-- Temperaturas, pH, concentración de salmuera, verificaciones de balanza y detector…
CREATE TABLE mes.lectura (
    num           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    variable      text NOT NULL,
    valor         numeric NOT NULL,
    unidad_medida text NOT NULL,
    equipo        mes.codigo REFERENCES mes.equipo,
    unidad        mes.codigo REFERENCES mes.unidad,
    persona       int REFERENCES mes.persona,
    origen        mes.origen_dato NOT NULL,
    en            timestamptz NOT NULL
);

CREATE TABLE mes.limpieza (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    equipo    mes.codigo NOT NULL REFERENCES mes.equipo,
    inicio    timestamptz NOT NULL,
    fin       timestamptz,
    resultado text CHECK (resultado IN ('CONFORME', 'NO_CONFORME')),
    persona   int REFERENCES mes.persona,
    origen    mes.origen_dato NOT NULL,
    CHECK (fin IS NULL OR fin >= inicio)
);

-- ───────────────────────── Calidad ─────────────────────────
CREATE TABLE mes.decision_calidad (
    num        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad     mes.codigo NOT NULL REFERENCES mes.unidad,
    estado     text NOT NULL CHECK (estado IN
        ('PENDIENTE', 'LIBERADO', 'RETENIDO', 'CONCESION', 'REPROCESO', 'OTRO_DESTINO', 'DESTRUIDO')),
    motivo     text,
    persona    int REFERENCES mes.persona,
    automatica boolean NOT NULL DEFAULT false,
    en         timestamptz NOT NULL DEFAULT now(),
    CHECK (automatica = (persona IS NULL))
);
CREATE INDEX ON mes.decision_calidad (unidad, num);

-- Estado actual de cada unidad: la última decisión
CREATE VIEW mes.estado_calidad AS
    SELECT DISTINCT ON (unidad) unidad, estado, motivo, persona, automatica, en
    FROM mes.decision_calidad ORDER BY unidad, num DESC;

CREATE TABLE mes.destino_permitido (
    causa   text NOT NULL CHECK (causa IN
        ('METAL', 'BAJO_PESO', 'PEDIDO_OPERADOR', 'PASTEURIZACION', 'ESPECIFICACION', 'DEVUELTO', 'VENCIDO')),
    destino text NOT NULL CHECK (destino IN
        ('DESTRUCCION', 'REPROCESO', 'OTRO_CANAL', 'CONCESION', 'LIBERACION', 'NO_ALIMENTO')),
    PRIMARY KEY (causa, destino)
);

CREATE TABLE mes.disposicion (
    num             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad          mes.codigo NOT NULL REFERENCES mes.unidad,
    causa           text NOT NULL,
    destino         text NOT NULL,
    piezas          int CHECK (piezas >= 0),
    kg              numeric CHECK (kg >= 0),
    valor_recuperado numeric,                 -- NULL = no se sabe (no es cero)
    motivo          text NOT NULL CHECK (length(trim(motivo)) > 0),
    persona         int NOT NULL REFERENCES mes.persona,
    origen          mes.origen_dato NOT NULL,
    en              timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (causa, destino) REFERENCES mes.destino_permitido
);

-- Una unidad que llegó devuelta o vencida (aunque todavía no tenga destino final)
CREATE TABLE mes.devolucion (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad  mes.codigo NOT NULL REFERENCES mes.unidad,
    causa   text NOT NULL CHECK (causa IN ('DEVUELTO', 'VENCIDO')),
    motivo  text NOT NULL,
    persona int NOT NULL REFERENCES mes.persona,
    origen  mes.origen_dato NOT NULL,
    en      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mes.despacho (
    num      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    unidad   mes.codigo NOT NULL REFERENCES mes.unidad,
    cliente  text NOT NULL,
    remision text NOT NULL,
    cantidad numeric CHECK (cantidad > 0),
    persona  int NOT NULL REFERENCES mes.persona,
    origen   mes.origen_dato NOT NULL,
    en       timestamptz NOT NULL DEFAULT now()
);

-- ───────────────────────── Lo que llega del SCADA ─────────────────────────
-- Cada mensaje tal como llegó. Mismo id y contenido = no se repite; contenido distinto = revisión nueva.
CREATE TABLE mes.mensaje_scada (
    num       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tipo      text NOT NULL CHECK (tipo IN ('registro_turno', 'registro_orden')),
    id        mes.codigo NOT NULL,
    huella    text NOT NULL CHECK (huella ~ '^[0-9a-f]{64}$'),
    contenido jsonb NOT NULL CHECK (jsonb_typeof(contenido) = 'object'),
    simulado  boolean NOT NULL,
    fuente    text,
    recibido  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tipo, id, huella),
    CHECK (contenido ->> 'tipo' = tipo AND contenido ->> 'id' = id::text)
);

CREATE VIEW mes.mensaje_vigente AS
    SELECT DISTINCT ON (tipo, id) num, tipo, id, huella, contenido, simulado, fuente, recibido,
           count(*) OVER (PARTITION BY tipo, id) AS numero_revisiones
    FROM mes.mensaje_scada ORDER BY tipo, id, num DESC;

-- Causa de los paros (lista fija de los procedimientos del equipo)
CREATE TABLE mes.causa_paro (codigo text PRIMARY KEY, nombre text NOT NULL);
CREATE TABLE mes.paro_clasificacion (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    turno   mes.codigo NOT NULL,
    equipo  text NOT NULL,
    desde   timestamptz NOT NULL,
    causa   text NOT NULL REFERENCES mes.causa_paro,
    detalle text,
    persona int NOT NULL REFERENCES mes.persona,
    en      timestamptz NOT NULL DEFAULT now(),
    CHECK (causa <> 'OTRA' OR length(trim(coalesce(detalle, ''))) > 0)
);

CREATE TABLE mes.aprobacion_turno (
    turno       mes.codigo PRIMARY KEY,
    persona     int NOT NULL REFERENCES mes.persona,
    observacion text,
    en          timestamptz NOT NULL DEFAULT now()
);

-- ───────────────────────── Órdenes que el MES manda y qué pasó con ellas ─────────────────────────
CREATE TABLE mes.envio (
    id      mes.codigo PRIMARY KEY,
    tipo    text NOT NULL CHECK (tipo IN ('ORDEN', 'RETIRO', 'PARO_PROGRAMADO', 'SOLICITUD', 'ACUSE')),
    topico  text NOT NULL,
    cuerpo  jsonb NOT NULL,
    persona int REFERENCES mes.persona,
    en      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE mes.envio_resultado (
    num     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    envio   mes.codigo NOT NULL REFERENCES mes.envio,
    estado  text NOT NULL CHECK (estado IN ('ENVIADO', 'ACEPTADO', 'RECHAZADO', 'HECHO', 'FALLIDO', 'SIN_RESPUESTA')),
    fuente  text NOT NULL CHECK (fuente IN ('MES', 'SCADA', 'EQUIPO', 'PERSONA')),
    equipo  text,
    persona int REFERENCES mes.persona,
    detalle text,
    en      timestamptz NOT NULL DEFAULT now(),
    -- «aceptado» no es «hecho»: solo lo dice el equipo, o una persona que lo comprobó
    CHECK (estado <> 'HECHO' OR fuente = 'EQUIPO' OR (fuente = 'PERSONA' AND persona IS NOT NULL))
);

-- ───────────────────────── Reglas ─────────────────────────
CREATE FUNCTION mes.no_modificar() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    RAISE EXCEPTION 'La historia no se modifica ni se borra (%). Se corrige con un registro nuevo.', TG_TABLE_NAME;
END $$;

CREATE FUNCTION mes.sin_simulados() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE fila jsonb := to_jsonb(NEW);
BEGIN
    IF (fila ->> 'origen' = 'SIMULADO' OR fila ->> 'simulado' = 'true')
       AND (SELECT nombre FROM mes.entorno) IS DISTINCT FROM 'pruebas' THEN
        RAISE EXCEPTION 'La base real no admite datos simulados (%)', TG_TABLE_NAME;
    END IF;
    RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['mensaje_scada', 'decision_calidad', 'disposicion', 'devolucion', 'despacho', 'genealogia',
        'lote_fase', 'lectura', 'limpieza', 'paro_clasificacion', 'aprobacion_turno', 'envio', 'envio_resultado',
        'especificacion_peso', 'tarifa'] LOOP
        EXECUTE format('CREATE TRIGGER historia_fija BEFORE UPDATE OR DELETE ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.no_modificar()', t);
        EXECUTE format('CREATE TRIGGER historia_no_se_vacia BEFORE TRUNCATE ON mes.%I FOR EACH STATEMENT EXECUTE FUNCTION mes.no_modificar()', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['mensaje_scada', 'unidad', 'genealogia', 'lote_fase', 'lectura', 'limpieza', 'disposicion',
        'devolucion', 'despacho'] LOOP
        EXECUTE format('CREATE TRIGGER sin_simulados BEFORE INSERT ON mes.%I FOR EACH ROW EXECUTE FUNCTION mes.sin_simulados()', t);
    END LOOP;
END $$;

CREATE FUNCTION mes.tiene_rol(p int, r text) RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT EXISTS (SELECT 1 FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id
                   WHERE x.id = p AND x.activo AND y.rol = r)
$$;

-- Un candado por unidad: así no se puede retener y despachar a la vez
CREATE FUNCTION mes.candado_calidad() RETURNS void LANGUAGE sql SET search_path = pg_catalog AS $$
    SELECT pg_advisory_xact_lock(7316001)
$$;

CREATE FUNCTION mes.regla_decision() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE actual text;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT estado INTO actual FROM mes.estado_calidad WHERE unidad = NEW.unidad;
    IF actual = 'DESTRUIDO' THEN
        RAISE EXCEPTION 'El lote % ya está destruido', NEW.unidad;
    END IF;
    IF NEW.automatica THEN
        IF NEW.estado NOT IN ('RETENIDO', 'PENDIENTE') THEN
            RAISE EXCEPTION 'El MES solo puede retener o dejar pendiente: liberar o disponer es de Calidad';
        END IF;
    ELSE
        IF NOT EXISTS (SELECT 1 FROM mes.persona WHERE id = NEW.persona AND activo) THEN
            RAISE EXCEPTION 'La persona no está activa';
        END IF;
        IF NEW.estado <> 'PENDIENTE' AND length(trim(coalesce(NEW.motivo, ''))) = 0 THEN
            RAISE EXCEPTION 'La decisión necesita un motivo';
        END IF;
        -- retener lo puede pedir cualquiera (es seguro y reversible); lo demás, solo Calidad
        IF NEW.estado NOT IN ('RETENIDO', 'PENDIENTE') AND NOT mes.tiene_rol(NEW.persona, 'CA') THEN
            RAISE EXCEPTION 'Solo Calidad puede liberar o disponer';
        END IF;
    END IF;
    -- «pendiente» es el punto de partida: nunca levanta una retención ni deshace una decisión
    IF NEW.estado = 'PENDIENTE' AND actual IS NOT NULL AND actual <> 'PENDIENTE' THEN
        RAISE EXCEPTION 'El lote % está en %: no puede volver a pendiente', NEW.unidad, actual;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.decision_calidad FOR EACH ROW EXECUTE FUNCTION mes.regla_decision();

CREATE FUNCTION mes.solo_calidad() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    IF NOT mes.tiene_rol(NEW.persona, 'CA') THEN
        RAISE EXCEPTION 'Solo Calidad puede asignar el destino';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.disposicion FOR EACH ROW EXECUTE FUNCTION mes.solo_calidad();

CREATE FUNCTION mes.con_candado() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    PERFORM mes.candado_calidad();
    RETURN NEW;
END $$;
CREATE TRIGGER candado BEFORE INSERT ON mes.devolucion FOR EACH ROW EXECUTE FUNCTION mes.con_candado();
CREATE TRIGGER candado BEFORE INSERT ON mes.genealogia FOR EACH ROW EXECUTE FUNCTION mes.con_candado();

-- Genealogía hacia atrás (de qué salió) y hacia adelante (a dónde fue). UNION evita vueltas sin fin.
CREATE FUNCTION mes.atras(u text) RETURNS TABLE (unidad text) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    WITH RECURSIVE r(x) AS (
        SELECT g.desde::text FROM mes.genealogia g WHERE g.hacia::text = u
        UNION
        SELECT g.desde::text FROM mes.genealogia g JOIN r ON g.hacia::text = r.x
    ) SELECT x FROM r WHERE x <> u
$$;
CREATE FUNCTION mes.adelante(u text) RETURNS TABLE (unidad text) LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    WITH RECURSIVE r(x) AS (
        SELECT g.hacia::text FROM mes.genealogia g WHERE g.desde::text = u
        UNION
        SELECT g.hacia::text FROM mes.genealogia g JOIN r ON g.desde::text = r.x
    ) SELECT x FROM r WHERE x <> u
$$;

-- Por qué una unidad no se puede usar ni despachar (por ella misma). NULL = nada lo impide.
CREATE FUNCTION mes.impedimento(u text) RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
    SELECT coalesce(
        (SELECT 'está ' || lower(e.estado) FROM mes.estado_calidad e
          WHERE e.unidad::text = u AND e.estado IN ('RETENIDO', 'DESTRUIDO', 'OTRO_DESTINO')),
        (SELECT 'fue ' || lower(d.causa) FROM mes.devolucion d WHERE d.unidad::text = u LIMIT 1),
        (SELECT 'fue ' || lower(p.causa) FROM mes.disposicion p
          WHERE p.unidad::text = u AND p.causa IN ('DEVUELTO', 'VENCIDO') LIMIT 1))
$$;

CREATE VIEW mes.consumo_no_permitido AS
    SELECT g.desde, g.hacia, mes.impedimento(g.desde) AS porque, g.en
    FROM mes.genealogia g WHERE mes.impedimento(g.desde) IS NOT NULL;

CREATE FUNCTION mes.regla_despacho() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE u mes.unidad%ROWTYPE; actual text; malo record;
BEGIN
    PERFORM mes.candado_calidad();
    SELECT * INTO u FROM mes.unidad WHERE id = NEW.unidad;
    IF u.tipo <> 'LOTE_PRODUCTO' THEN
        RAISE EXCEPTION 'Solo se despachan lotes de producto empacado';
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
CREATE TRIGGER regla BEFORE INSERT ON mes.despacho FOR EACH ROW EXECUTE FUNCTION mes.regla_despacho();

CREATE FUNCTION mes.regla_receta() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF OLD.estado <> 'borrador' THEN RAISE EXCEPTION 'Una receta aprobada no se borra'; END IF;
        RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.estado <> 'borrador' THEN
        -- lo único permitido sobre una aprobada es retirarla, sin tocar nada más
        IF NOT (OLD.estado = 'aprobada' AND NEW.estado = 'retirada'
                AND to_jsonb(NEW) - 'estado' = to_jsonb(OLD) - 'estado') THEN
            RAISE EXCEPTION 'Una receta aprobada no se cambia: se crea una versión nueva';
        END IF;
    END IF;
    IF NEW.estado = 'aprobada' AND NOT mes.tiene_rol(NEW.aprobada_por, 'CA') THEN
        RAISE EXCEPTION 'Solo Calidad aprueba recetas';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT OR UPDATE OR DELETE ON mes.receta FOR EACH ROW EXECUTE FUNCTION mes.regla_receta();

CREATE FUNCTION mes.regla_receta_fase() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE fila jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
    IF EXISTS (SELECT 1 FROM mes.receta r WHERE r.id::text = fila ->> 'receta'
               AND r.version = (fila ->> 'version')::int AND r.estado <> 'borrador') THEN
        RAISE EXCEPTION 'Las fases de una receta aprobada no se cambian';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT OR UPDATE OR DELETE ON mes.receta_fase FOR EACH ROW EXECUTE FUNCTION mes.regla_receta_fase();

-- Una orden solo se libera con una receta aprobada
CREATE FUNCTION mes.regla_orden() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    IF NEW.estado = 'LIBERADA' AND (TG_OP = 'INSERT' OR OLD.estado IS DISTINCT FROM 'LIBERADA')
       AND NOT EXISTS (SELECT 1 FROM mes.receta r WHERE r.id = NEW.receta AND r.version = NEW.receta_version
                       AND r.estado = 'aprobada' AND r.producto = NEW.producto) THEN
        RAISE EXCEPTION 'No se puede liberar la orden %: su receta no está aprobada para ese producto', NEW.id;
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT OR UPDATE ON mes.orden FOR EACH ROW EXECUTE FUNCTION mes.regla_orden();

-- Un turno provisional no se aprueba, y aprueba el jefe de quesería
CREATE FUNCTION mes.regla_aprobacion() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE r jsonb;
BEGIN
    SELECT contenido INTO r FROM mes.mensaje_vigente WHERE tipo = 'registro_turno' AND id = NEW.turno;
    IF r IS NULL THEN RAISE EXCEPTION 'No hay registro del turno %', NEW.turno; END IF;
    IF r ->> 'datos_turno_completos' = 'false' THEN
        RAISE EXCEPTION 'El turno % es provisional: faltan datos', NEW.turno;
    END IF;
    IF NOT mes.tiene_rol(NEW.persona, 'JQ') THEN RAISE EXCEPTION 'Solo el jefe de quesería aprueba el turno'; END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER regla BEFORE INSERT ON mes.aprobacion_turno FOR EACH ROW EXECUTE FUNCTION mes.regla_aprobacion();

-- ───────────────────────── Datos de arranque ─────────────────────────
INSERT INTO mes.rol VALUES ('JQ', 'Jefe de quesería'), ('OP', 'Operador o quesero'), ('CA', 'Calidad'),
    ('MT', 'Mantenimiento'), ('CO', 'Costos'), ('VP', 'Ventas y planeación'), ('GE', 'Gerencia');

INSERT INTO mes.producto VALUES ('Q1', 'Queso campesino 500 g', 500), ('Q2', 'Queso doble crema 500 g', 500),
    ('Q3', 'Queso mozzarella 2,5 kg', 2500);

-- Regla de peso de la sección 4.2 del diseño. Q3 no tiene: no se revisó su regla legal.
INSERT INTO mes.especificacion_peso (producto, version, rechazo_linea_g, promedio_lote_min_g, legal_t1_g, legal_t1_max_pct, legal_t2_g)
VALUES ('Q1', 1, 495, 500, 485, 2.5, 470), ('Q2', 1, 495, 500, 485, 2.5, 470);

INSERT INTO mes.equipo (id, nombre, nivel, padre) VALUES
    ('UBATE', 'Planta Ubaté', 'PLANTA', NULL), ('QUESOS', 'Área de quesos', 'AREA', 'UBATE'),
    ('PROCESO', 'Celda de proceso de queso', 'CELDA', 'QUESOS'), ('EMPAQUE', 'Celda de empaque', 'CELDA', 'QUESOS'),
    ('TQ-301', 'Tina 1 (campesino)', 'UNIDAD', 'PROCESO'), ('TQ-302', 'Tina 2 (doble crema)', 'UNIDAD', 'PROCESO'),
    ('TQ-303', 'Tina 3 (mozzarella)', 'UNIDAD', 'PROCESO'), ('AC-311', 'Mesas de acidificación', 'UNIDAD', 'PROCESO'),
    ('HI-306', 'Hiladora', 'UNIDAD', 'PROCESO'), ('SA-307', 'Salmuera', 'UNIDAD', 'PROCESO'),
    ('CF-314', 'Enfriamiento', 'UNIDAD', 'PROCESO'), ('E16', 'Termoformadora y robot', 'UNIDAD', 'EMPAQUE'),
    ('CW-318', 'Codificación, peso y metales (E18)', 'EQUIPO', 'EMPAQUE'), ('CA-321', 'Cámaras de producto terminado', 'UNIDAD', 'QUESOS');

-- Recetas en BORRADOR: ninguna está aprobada hasta que Calidad la apruebe en el MES
INSERT INTO mes.receta (id, version, producto, litros_por_lote, piezas_esperadas) VALUES
    ('RM-Q1', 3, 'Q1', 4500, 1098), ('RM-Q2', 3, 'Q2', 3000, 819), ('RM-Q3', 3, 'Q3', 1500, NULL);

INSERT INTO mes.destino_permitido (causa, destino) VALUES
    ('METAL', 'DESTRUCCION'),
    ('BAJO_PESO', 'REPROCESO'), ('BAJO_PESO', 'OTRO_CANAL'), ('BAJO_PESO', 'DESTRUCCION'),
    ('PASTEURIZACION', 'LIBERACION'), ('PASTEURIZACION', 'DESTRUCCION'),
    ('ESPECIFICACION', 'CONCESION'), ('ESPECIFICACION', 'REPROCESO'), ('ESPECIFICACION', 'OTRO_CANAL'), ('ESPECIFICACION', 'DESTRUCCION'),
    ('DEVUELTO', 'DESTRUCCION'), ('DEVUELTO', 'NO_ALIMENTO'),
    ('VENCIDO', 'DESTRUCCION'), ('VENCIDO', 'NO_ALIMENTO');
-- PEDIDO_OPERADOR no tiene destinos a propósito: Calidad primero registra la causa real.

INSERT INTO mes.causa_paro VALUES ('FALLA_MECANICA', 'Falla mecánica'), ('FALLA_ELECTRICA', 'Falla eléctrica'),
    ('FALTA_MATERIAL', 'Falta de material'), ('LIMPIEZA', 'Limpieza'), ('CAMBIO_REFERENCIA', 'Cambio de referencia'),
    ('ESPERA_CALIDAD', 'Espera de calidad'), ('FALTA_PERSONAL', 'Falta de personal'), ('OTRA', 'Otra');

-- Precios y costos del modelo financiero que está en Git: SUPUESTOS del caso
INSERT INTO mes.tarifa (concepto, version, valor, unidad, calidad_dato, fuente)
SELECT c, 1, v, u, 'SUPUESTA', 'Modelo financiero del caso (Git)' FROM (VALUES
    ('leche_planta', 1980, '$/L'), ('precio_Q1', 19500, '$/kg'), ('precio_Q2', 22000, '$/kg'), ('precio_Q3', 24000, '$/kg'),
    ('insumos_empaque_Q1', 750, '$/kg'), ('insumos_empaque_Q2', 900, '$/kg'), ('insumos_empaque_Q3', 800, '$/kg'),
    ('descuento_otro_canal', 0.30, 'fracción'), ('operario_anual', 36000000, '$/año'), ('dias_operacion', 294, 'días/año')
) AS t(c, v, u);

-- ───────────────────────── Permisos de la aplicación ─────────────────────────
REVOKE ALL ON SCHEMA mes FROM PUBLIC;
GRANT USAGE ON SCHEMA mes TO mes_app;
GRANT SELECT ON ALL TABLES IN SCHEMA mes TO mes_app;
-- Registrar: sí. Cambiar o borrar la historia: no (además de los candados de arriba).
GRANT INSERT ON mes.mensaje_scada, mes.decision_calidad, mes.disposicion, mes.devolucion, mes.despacho, mes.genealogia,
    mes.lote_fase, mes.lectura, mes.limpieza, mes.paro_clasificacion, mes.aprobacion_turno, mes.envio, mes.envio_resultado,
    mes.unidad, mes.orden, mes.lote_programado, mes.lote_programado_material, mes.material, mes.receta, mes.receta_fase,
    mes.tarifa TO mes_app;
GRANT UPDATE (estado, inicio_prog, fin_prog, prioridad) ON mes.orden TO mes_app;
GRANT UPDATE (estado, aprobada_por, aprobada_en, litros_por_lote, piezas_esperadas) ON mes.receta TO mes_app;
-- Personas, roles, equipos, productos, límites de peso y destinos permitidos los administra solo el administrador.
