import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PdtdScreen } from '../types';
import { useEditor } from '../store';
import { profileForProject } from '../lib/profiles';
import { ZONE_LABELS, ZONES, zoneElements } from '../lib/pdtd';
import { cssColor } from '../lib/textStyle';
import { buildNavGraph, type NavEdge, type NavNode } from '../lib/navigation';

const THUMB_W = 120;
const PAD = 8;
const LABEL_H = 34;
const COL_GAP = 130;
const ROW_GAP = 40;
const MARGIN = 60;
/** Margen superior: deja sitio a las flechas de regreso, que pasan por arriba de las tarjetas. */
const TOP = 150;
const MISSING_H = 56;

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface View {
  x: number;
  y: number;
  k: number;
}

/** Miniatura de la pantalla: fondo y rectángulos de los botones en su color, recortada al área visible. */
const ScreenThumb = memo(function ScreenThumb({
  screen,
  width,
  height,
  visibleWidth,
  visibleHeight,
}: {
  screen: PdtdScreen;
  width: number;
  height: number;
  visibleWidth: number;
  visibleHeight: number;
}) {
  const headerHeight = Number(screen.Header?.Height) || 0;
  const bodyHeight = Number(screen.Body?.Height) || 0;
  const offset = { Header: 0, Body: headerHeight, Footer: headerHeight + bodyHeight };
  return (
    <svg x={PAD} y={PAD} width={width} height={height} viewBox={`0 0 ${visibleWidth} ${visibleHeight}`}>
      <rect width={visibleWidth} height={visibleHeight} fill={cssColor(screen.Body?.BackColor, '#ffffff')} />
      {headerHeight > 0 ? (
        <rect width={visibleWidth} height={headerHeight} fill={cssColor(screen.Header?.BackColor, '#eceff1')} />
      ) : null}
      {ZONES.map((zone) =>
        zoneElements(screen, zone, 'button').map((button, at) => {
          const image = Boolean(String(button?.Icon?.Imagen ?? '').trim());
          return (
            <rect
              key={`${zone}-${at}`}
              x={Number(button.X) || 0}
              y={(Number(button.Y) || 0) + offset[zone]}
              width={Math.max(1, Number(button.Width) || 0)}
              height={Math.max(1, Number(button.Height) || 0)}
              rx={3}
              fill={cssColor(button?.Text?.BackColor, image ? '#b0bec5' : '#dfe4e8')}
              stroke="rgba(0,0,0,0.18)"
              strokeWidth={2}
            />
          );
        }),
      )}
    </svg>
  );
});

function cubicMid(p0: number, p1: number, p2: number, p3: number): number {
  return (p0 + 3 * p1 + 3 * p2 + p3) / 8;
}

/** Curva de una arista y el punto medio donde va su número. */
function edgeGeometry(from: Box, to: Box, self: boolean): { d: string; mx: number; my: number } {
  if (self) {
    const sx = from.x + from.w - 34;
    const ex = from.x + from.w;
    const ey = from.y + 26;
    return {
      d: `M ${sx} ${from.y} C ${sx} ${from.y - 56}, ${ex + 52} ${from.y - 30}, ${ex} ${ey}`,
      mx: ex + 18,
      my: from.y - 26,
    };
  }
  const x1 = from.x + from.w;
  const y1 = from.y + from.h / 2;
  const x2 = to.x;
  const y2 = to.y + to.h / 2;
  if (x2 > x1 + 10) {
    const dx = Math.max(40, (x2 - x1) / 2);
    return {
      d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`,
      mx: cubicMid(x1, x1 + dx, x2 - dx, x2),
      my: cubicMid(y1, y1, y2, y2),
    };
  }
  // Regreso a una columna anterior (o a la misma): sale y entra por arriba.
  const ax = from.x + from.w / 2;
  const bx = to.x + to.w / 2;
  const lift = Math.min(TOP - 24, 70 + Math.abs(ax - bx) * 0.12);
  const top = Math.min(from.y, to.y) - lift;
  return {
    d: `M ${ax} ${from.y} C ${ax} ${top}, ${bx} ${top}, ${bx} ${to.y}`,
    mx: cubicMid(ax, ax, bx, bx),
    my: cubicMid(from.y, top, top, to.y),
  };
}

function edgeTitle(edge: NavEdge, target: string): string {
  const kind = edge.type === 'popUp' ? 'Pop-up' : 'Ir a pantalla';
  const buttons = edge.links
    .map((link) => `• ${link.label || 'sin texto'} (${ZONE_LABELS[link.zone]}, botón ${link.buttonIndex + 1})`)
    .join('\n');
  return `${kind} → ${target}\n${buttons}`;
}

export function NavMap() {
  const project = useEditor((state) => state.previewProject ?? state.project);
  const selectScreen = useEditor((state) => state.selectScreen);
  const selectButton = useEditor((state) => state.selectButton);
  const setView = useEditor((state) => state.setView);
  const [hover, setHover] = useState<string | null>(null);
  const [view, setViewBox] = useState<View>({ x: 0, y: 0, k: 1 });
  const frame = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);

  const profile = profileForProject(project);
  const graph = useMemo(() => (project ? buildNavGraph(project) : null), [project]);
  const thumbH = Math.round((THUMB_W * profile.visibleHeight) / profile.visibleWidth);
  const nodeW = THUMB_W + PAD * 2;
  const nodeH = thumbH + PAD * 2 + LABEL_H;

  const layout = useMemo(() => {
    const boxes = new Map<string, Box>();
    const empty = { boxes, missingBoxes: new Map<number, Box>(), missingX: 0, orphanX: 0, width: 0, height: 0 };
    if (!graph) return empty;
    // Columnas: las alcanzables por distancia, luego los destinos que no existen (junto a quien
    // los apunta) y al final las pantallas sin acceso.
    const reachableColumns = Math.max(0, ...graph.nodes.filter((node) => node.reachable).map((node) => node.column + 1));
    const missingColumn = reachableColumns;
    const orphanColumn = reachableColumns + (graph.missing.length ? 1 : 0);
    const columnX = (column: number) => MARGIN + column * (nodeW + COL_GAP);
    let maxBottom = 0;
    for (const node of graph.nodes) {
      const box = {
        x: columnX(node.reachable ? node.column : orphanColumn),
        y: TOP + node.row * (nodeH + ROW_GAP),
        w: nodeW,
        h: nodeH,
      };
      boxes.set(node.uid, box);
      maxBottom = Math.max(maxBottom, box.y + box.h);
    }
    const missingBoxes = new Map<number, Box>();
    graph.missing.forEach((index, row) => {
      const box = { x: columnX(missingColumn), y: TOP + row * (MISSING_H + ROW_GAP), w: nodeW, h: MISSING_H };
      missingBoxes.set(index, box);
      maxBottom = Math.max(maxBottom, box.y + box.h);
    });
    const columns = graph.unreachableColumn >= 0 ? orphanColumn + 1 : reachableColumns + (graph.missing.length ? 1 : 0);
    return {
      boxes,
      missingBoxes,
      missingX: columnX(missingColumn),
      orphanX: columnX(orphanColumn),
      width: MARGIN * 2 + columns * nodeW + Math.max(0, columns - 1) * COL_GAP,
      height: maxBottom + MARGIN,
    };
  }, [graph, nodeW, nodeH]);

  const fit = useCallback(() => {
    const element = frame.current;
    if (!element || !layout.width) return;
    const k = Math.min(1.2, element.clientWidth / layout.width, element.clientHeight / layout.height);
    setViewBox({
      k,
      x: (element.clientWidth - layout.width * k) / 2,
      y: Math.max(0, (element.clientHeight - layout.height * k) / 2),
    });
  }, [layout.width, layout.height]);

  // Se ajusta al abrir el mapa y cuando cambia el tamaño del diagrama.
  useLayoutEffect(() => {
    fit();
  }, [fit]);

  // Zoom con la rueda alrededor del cursor. React registra wheel como pasivo, por eso va nativo.
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const mx = event.clientX - rect.left;
      const my = event.clientY - rect.top;
      setViewBox((current) => {
        const k = Math.min(2.5, Math.max(0.15, current.k * Math.exp(-event.deltaY * 0.0015)));
        return { k, x: mx - ((mx - current.x) * k) / current.k, y: my - ((my - current.y) * k) / current.k };
      });
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, []);

  if (!project || !graph) return null;

  const screenByUid = new Map(project.screens.map((screen) => [screen.uid, screen]));
  const nodeByUid = new Map(graph.nodes.map((node) => [node.uid, node]));
  const orphans = graph.nodes.filter((node) => !node.reachable);
  const deadEnds = graph.nodes.filter((node) => node.deadEnd);
  const brokenEdges = graph.edges.filter((edge) => !edge.toUid);
  const brokenCount = brokenEdges.reduce((sum, edge) => sum + edge.links.length, 0);
  const linkCount = graph.edges.reduce((sum, edge) => sum + edge.links.length, 0);

  const openScreen = (uid: string) => {
    selectScreen(uid);
    setView('editor');
  };

  const openEdge = (edge: NavEdge) => {
    const link = edge.links[0];
    selectScreen(edge.fromUid);
    selectButton(link.buttonIndex, link.zone, 'button');
    setView('editor');
  };

  const touches = (edge: NavEdge, uid: string) => edge.fromUid === uid || edge.toUid === uid;
  const nodeName = (node: NavNode) => `${String(node.index).padStart(2, '0')} · ${node.id || 'sin nombre'}`;
  const targetName = (edge: NavEdge) => {
    const node = edge.toUid ? nodeByUid.get(edge.toUid) : undefined;
    return node ? nodeName(node) : `pantalla ${edge.toIndex} (no existe)`;
  };

  return (
    <div className="nav-map">
      <div className="nav-map-bar">
        <div className="nav-map-stats">
          <span><strong>{graph.nodes.length}</strong> pantallas</span>
          <span><strong>{linkCount}</strong> {linkCount === 1 ? 'botón' : 'botones'} de navegación</span>
          <span className={orphans.length ? 'warn' : ''}><strong>{orphans.length}</strong> sin acceso</span>
          <span className={deadEnds.length ? 'warn' : ''}><strong>{deadEnds.length}</strong> sin salida</span>
          <span className={brokenCount ? 'error' : ''}><strong>{brokenCount}</strong> rotos</span>
        </div>
        <div className="nav-map-actions">
          <button type="button" className="small-button" onClick={fit}>Ajustar</button>
          <button type="button" className="small-button" onClick={() => setViewBox((current) => ({ ...current, k: 1 }))}>
            100 %
          </button>
        </div>
      </div>

      {orphans.length || brokenEdges.length ? (
        <div className="nav-map-issues">
          {orphans.length ? (
            <div>
              <span className="nav-map-issue-label">Sin acceso desde la pantalla inicial:</span>
              {orphans.map((node) => (
                <button key={node.uid} type="button" className="nav-map-chip warn" onClick={() => openScreen(node.uid)}>
                  {nodeName(node)}
                </button>
              ))}
            </div>
          ) : null}
          {brokenEdges.length ? (
            <div>
              <span className="nav-map-issue-label">Botones que llevan a una pantalla que no existe:</span>
              {brokenEdges.map((edge) => {
                const from = nodeByUid.get(edge.fromUid);
                return (
                  <button key={edge.key} type="button" className="nav-map-chip error" onClick={() => openEdge(edge)}>
                    {from ? nodeName(from) : '?'} → {edge.toIndex}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className="nav-map-frame"
        ref={frame}
        onPointerDown={(event) => {
          if ((event.target as Element).closest('.nav-map-node, .nav-map-edge')) return;
          pan.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const start = pan.current;
          if (!start) return;
          setViewBox((current) => ({ ...current, x: start.vx + event.clientX - start.x, y: start.vy + event.clientY - start.y }));
        }}
        onPointerUp={() => {
          pan.current = null;
        }}
        onPointerCancel={() => {
          pan.current = null;
        }}
      >
        <svg className="nav-map-svg" role="group" aria-label="Mapa de navegación entre pantallas">
          <defs>
            <marker id="nav-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" fill="context-stroke" />
            </marker>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {graph.unreachableColumn >= 0 ? (
              <text className="nav-map-column-label" x={layout.orphanX} y={TOP - 18}>
                Sin acceso
              </text>
            ) : null}
            {graph.missing.length ? (
              <text className="nav-map-column-label error" x={layout.missingX} y={TOP - 18}>
                No existen
              </text>
            ) : null}

            {graph.edges.map((edge) => {
              const from = layout.boxes.get(edge.fromUid);
              const to = edge.toUid ? layout.boxes.get(edge.toUid) : layout.missingBoxes.get(edge.toIndex);
              if (!from || !to) return null;
              const geometry = edgeGeometry(from, to, edge.fromUid === edge.toUid);
              const count = edge.links.length;
              const classes = ['nav-map-edge'];
              if (edge.type === 'popUp') classes.push('popup');
              if (!edge.toUid) classes.push('broken');
              if (hover) classes.push(touches(edge, hover) ? 'hot' : 'dim');
              return (
                <g key={edge.key} className={classes.join(' ')} onClick={() => openEdge(edge)}>
                  <title>{edgeTitle(edge, targetName(edge))}</title>
                  <path className="nav-map-edge-hit" d={geometry.d} />
                  <path className="nav-map-edge-line" d={geometry.d} markerEnd="url(#nav-arrow)" />
                  {count > 1 ? (
                    <g transform={`translate(${geometry.mx} ${geometry.my})`}>
                      <circle r={10} className="nav-map-edge-badge" />
                      <text className="nav-map-edge-count" textAnchor="middle" dy="0.35em">{count}</text>
                    </g>
                  ) : null}
                </g>
              );
            })}

            {graph.nodes.map((node) => {
              const box = layout.boxes.get(node.uid);
              const screen = screenByUid.get(node.uid);
              if (!box || !screen) return null;
              const selected = node.uid === project.selectedScreenUid;
              const dim =
                hover !== null &&
                hover !== node.uid &&
                !graph.edges.some((edge) => touches(edge, hover) && touches(edge, node.uid));
              const flags = [node.start ? 'inicio' : '', node.reachable ? '' : 'sin acceso', node.deadEnd ? 'sin salida' : '']
                .filter(Boolean)
                .join(', ');
              const classes = ['nav-map-node'];
              if (selected) classes.push('selected');
              if (!node.reachable) classes.push('orphan');
              if (dim) classes.push('dim');
              return (
                <g
                  key={node.uid}
                  className={classes.join(' ')}
                  transform={`translate(${box.x} ${box.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`Pantalla ${nodeName(node)}${flags ? ` (${flags})` : ''}. Abrir en el editor.`}
                  onPointerEnter={() => setHover(node.uid)}
                  onPointerLeave={() => setHover(null)}
                  onFocus={() => setHover(node.uid)}
                  onBlur={() => setHover(null)}
                  onClick={() => openScreen(node.uid)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      openScreen(node.uid);
                    }
                  }}
                >
                  <title>{`${nodeName(node)}${flags ? ` — ${flags}` : ''}`}</title>
                  <rect className="nav-map-card" width={box.w} height={box.h} rx={6} />
                  <ScreenThumb
                    screen={screen.compact}
                    width={THUMB_W}
                    height={thumbH}
                    visibleWidth={profile.visibleWidth}
                    visibleHeight={profile.visibleHeight}
                  />
                  <rect className="nav-map-thumb-border" x={PAD} y={PAD} width={THUMB_W} height={thumbH} />
                  <text className="nav-map-node-title" x={PAD} y={PAD + thumbH + 16}>
                    {String(node.index).padStart(2, '0')} · {(node.id || 'sin nombre').slice(0, 16)}
                  </text>
                  <text className="nav-map-node-meta" x={PAD} y={PAD + thumbH + 29}>
                    {node.outgoing} salidas · {node.incoming} entradas
                  </text>
                  {node.start || node.deadEnd ? (
                    <g transform={`translate(${box.w - 8} 0)`}>
                      <rect
                        className={`nav-map-flag ${node.start ? 'start' : 'dead'}`}
                        x={node.start ? -44 : -64}
                        y={-9}
                        width={node.start ? 44 : 64}
                        height={18}
                        rx={9}
                      />
                      <text className="nav-map-flag-text" x={node.start ? -22 : -32} y={0} textAnchor="middle" dy="0.35em">
                        {node.start ? 'Inicio' : 'Sin salida'}
                      </text>
                    </g>
                  ) : null}
                </g>
              );
            })}

            {graph.missing.map((index) => {
              const box = layout.missingBoxes.get(index);
              if (!box) return null;
              return (
                <g key={`missing-${index}`} className="nav-map-missing" transform={`translate(${box.x} ${box.y})`}>
                  <rect width={box.w} height={box.h} rx={6} />
                  <text x={box.w / 2} y={22} textAnchor="middle">Pantalla {index}</text>
                  <text x={box.w / 2} y={40} textAnchor="middle" className="small">no existe</text>
                </g>
              );
            })}
          </g>
        </svg>

        <div className="nav-map-legend" aria-hidden="true">
          <span><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" className="legend-goto" /></svg> Ir a pantalla</span>
          <span><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" className="legend-popup" /></svg> Pop-up</span>
          <span><svg width="28" height="8"><line x1="0" y1="4" x2="28" y2="4" className="legend-broken" /></svg> Destino inexistente</span>
          <span className="muted">Rueda: zoom · Arrastra el fondo para moverte · Clic: abrir</span>
        </div>
      </div>
    </div>
  );
}
