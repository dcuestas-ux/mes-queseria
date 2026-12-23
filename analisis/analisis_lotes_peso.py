"""Dos comprobaciones para el documento del MES, solo con datos SIMULADOS.
1) Descomposición de la duración de cada lote con la línea de tiempo del registro de turno.
2) Valor económico por lote de las opciones de peso (distribución normal, supuesto).
Solo lee archivos del SCADA; no escribe en su carpeta."""
import json, glob, math, os, subprocess, sys
from datetime import datetime

# la carpeta del SCADA la busca el mismo código que usa el MES (src/donde_scada.js)
_RAIZ = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
_donde = json.loads(subprocess.check_output(["node", "-p", "JSON.stringify(require('./src/donde_scada').dondeEstaElScada())"], cwd=_RAIZ, encoding="utf-8"))
if not _donde["encontrada"]:
    sys.exit("No encuentro el SCADA: " + _donde["porque"])
BASE = _donde["carpeta"]
T = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()

def analizar_carpeta(carpeta, nombre):
    turnos = []
    for f in sorted(glob.glob(os.path.join(BASE, carpeta, "TURNO-*.json"))):
        turnos.append(json.load(open(f, encoding="utf-8")))
    if not turnos:
        return
    lotes = {}
    for r in turnos:
        for o in ([r.get("orden")] if r.get("orden") else []) + r.get("ordenes_cerradas", []):
            for l in o.get("lotes", []):
                if l.get("inicio") and l.get("fin"):
                    lotes[l["id"]] = (o["id"], l)
    print("\n###", nombre)
    for r in turnos:
        lt = r.get("linea_tiempo") or {}
        print(" turno", r["id"], "| tramos:", {k: (len(v) if v else 0) for k, v in lt.items()},
              "| paros listados/total:", len(r.get("paros", [])), "/", r.get("paros_total"),
              "| alarmas listadas:", len(r.get("alarmas_turno", [])))
    for lid, (oid, l) in lotes.items():
        a, b = T(l["inicio"]), T(l["fin"])
        proc = l["buenas"] + l["rechazadas"]
        est = {}
        prog = {}
        cubierto = 0.0
        ideal = None
        for r in turnos:
            lt = r.get("linea_tiempo") or {}
            ideal = r.get("ciclo_ideal_s", ideal)
            for s in lt.get("linea") or []:
                x, y = max(a, T(s["desde"])), min(b, T(s["hasta"]))
                if y > x:
                    est[s["estado"]] = est.get(s["estado"], 0) + (y - x)
                    cubierto += y - x
            for s in lt.get("programa") or []:
                x, y = max(a, T(s["desde"])), min(b, T(s["hasta"]))
                if y > x:
                    prog[s["estado"]] = prog.get(s["estado"], 0) + (y - x)
        dur = b - a
        marcha = est.get("EN_MARCHA", 0)
        parado = cubierto - marcha
        t_ideal = proc * ideal
        print(" lote %-10s orden %-16s piezas %4d | total %6.0f s | ideal %6.0f | linea parada %5.0f | marcha lenta %5.0f | sin datos %4.0f | estados %s | programa %s"
              % (lid, oid, proc, dur, t_ideal, parado, marcha - t_ideal, dur - cubierto,
                 {k: round(v) for k, v in est.items()}, {k: round(v) for k, v in prog.items()}))

for c, n in [("ejemplos_mes/dia_tipico/informes", "Día típico (simulado)"),
             ("ejemplos_mes/informes", "Tres turnos de demostración (simulados)"),
             ("informes", "Informes sueltos (simulados)")]:
    analizar_carpeta(c, n)

# ---------- peso ----------
Phi = lambda z: 0.5 * (1 + math.erf(z / math.sqrt(2)))
MASA_G = 549000.0          # lote de referencia Q1 del SCADA
PRECIO_PIEZA = 19500 * 0.5  # $/pieza de 500 g a precio de distribuidor (modelo financiero)
EMPAQUE = 0.04 * PRECIO_PIEZA   # empaque como 4 % del precio (modelo financiero)
QUESO_LECHE_KG = 1980 / 0.122   # solo la leche que lleva 1 kg de queso

def lote(mu, sigma, lsl, r):
    """r = parte del precio que se recupera de una pieza rechazada (0 = se pierde)."""
    n = MASA_G / mu            # la misma masa da menos piezas si pesan más (se ignora el recorte de la cola rechazada)
    p = Phi((lsl - mu) / sigma)
    valor = n * ((1 - p) * PRECIO_PIEZA + p * PRECIO_PIEZA * r) - n * EMPAQUE
    return n, p, valor

def optimo(sigma, lsl, r, mu_min=500.0):
    best = max((lote(mu / 10, sigma, lsl, r)[2], mu / 10) for mu in range(int(mu_min * 10), 5400))
    return best[1], best[0]

print("\nvalor de 1 g de más en 1.098 piezas: $%.0f a precio de venta menos empaque 4%%; $%.0f solo leche"
      % (1.098 * (19500 * 0.96), 1.098 * QUESO_LECHE_KG))
base = {}
for r in (0.0, 0.7, 0.9):
    print("\nrecupera %.0f %% del precio de la pieza rechazada" % (r * 100))
    v0 = lote(505, 7, 495, r)[2]
    for et, mu, s in [("hoy 505 g, s=7", 505, 7), ("subir a 523 g, s=7", 523, 7), ("bajar variación: 505 g, s=2,5", 505, 2.5)]:
        n, p, v = lote(mu, s, 495, r)
        print("  %-32s piezas %6.1f | bajo 495 g %5.2f %% (%5.1f) | Cpk %.2f | valor $%s | frente a hoy $%+s"
              % (et, n, 100 * p, n * p, (mu - 495) / (3 * s), format(round(v), ","), format(round(v - v0), ",")))
    for s in (7, 4, 2.5):
        mu, v = optimo(s, 495, r)
        n, p, _ = lote(mu, s, 495, r)
        print("  mejor media con s=%s (>=500 g): %.1f g, rechazo %.2f %%, Cpk %.2f, frente a hoy $%+s"
              % (s, mu, 100 * p, (mu - 495) / (3 * s), format(round(v - v0), ",")))

print("\npunto de equilibrio de r entre 505 y 523 g (s=7):")
lo, hi = 0.0, 1.0
for _ in range(50):
    m = (lo + hi) / 2
    if lote(523, 7, 495, m)[2] > lote(505, 7, 495, m)[2]:
        lo = m
    else:
        hi = m
print("  r = %.2f (por debajo conviene subir a 523 g; por encima conviene dejar 505 g)" % lo)

print("\nnorma colombiana (Qn 500 g): promedio>=500; fraccion < 485 g y < 470 g")
for mu, s in [(502.5, 7), (505, 7), (502.5, 2.5)]:
    print("  media %.1f s %.1f: <495 %.2f %% | <485 %.3f %% | <470 %.6f %%"
          % (mu, s, 100 * Phi((495 - mu) / s), 100 * Phi((485 - mu) / s), 100 * Phi((470 - mu) / s)))

# ---------- tabla de opciones del documento (Q1, variación de hoy s = 7 g) ----------
print("\nopciones frente a hoy (505 g, s=7, límite 495), en miles de pesos por lote")
OPCIONES = [("A subir promedio a 523 g", 523, 7, 495), ("B bajar variacion a 2,5 g", 505, 2.5, 495),
            ("C limite 485 y promedio 502,5", 502.5, 7, 485), ("D variacion 2,5 g y promedio 502,5", 502.5, 2.5, 495),
            ("E solo promedio 502,5", 502.5, 7, 495), ("limite 485 con promedio 505", 505, 7, 485),
            ("limite 490 con promedio 505", 505, 7, 490)]
for et, mu, s, lsl in OPCIONES:
    fila = []
    for r in (0.0, 0.7, 0.9):
        fila.append(round((lote(mu, s, lsl, r)[2] - lote(505, 7, 495, r)[2]) / 1000))
    n, p, _ = lote(mu, s, lsl, 0)
    print("  %-36s piezas %6.1f rechazo %5.2f %% | r=0 %+5d | r=0,7 %+5d | r=0,9 %+5d" % (et, n, 100 * p, *fila))
print("\nmaterias primas de un lote Q1: leche $%.2f M + insumos y empaque $%.2f M; venta a distribuidor $%.2f M"
      % (4500 * 1980 / 1e6, 549 * 750 / 1e6, 549 * 19500 / 1e6))
print("una hora de un operario (36 M al año / 294 dias / 7 h): $%.0f" % (36e6 / 294 / 7))
