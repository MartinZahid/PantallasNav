import type { PdtdScreen, Project, ZoneId } from '../types';
import { ZONES, zoneElements } from './pdtd';

/** Tipos de acción que llevan a otra pantalla. Su `Value` es el `Index` de destino. */
export type LinkType = 'gotoScreen' | 'popUp';
const LINK_TYPES: string[] = ['gotoScreen', 'popUp'];

/** Un botón que lleva de una pantalla a otra. */
export interface ScreenLink {
  fromUid: string;
  /** Index de la pantalla destino tal como viene en la acción. */
  toIndex: number;
  /** uid de la pantalla destino, o null si no existe. */
  toUid: string | null;
  type: LinkType;
  zone: ZoneId;
  buttonIndex: number;
  label: string;
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && value !== '';
}

/** Todas las acciones gotoScreen/popUp del proyecto, con su destino resuelto. */
export function screenLinks(project: Project): ScreenLink[] {
  const byIndex = new Map<number, string>();
  for (const screen of project.screens) {
    const index = Number(screen.compact.Index);
    if (!byIndex.has(index)) byIndex.set(index, screen.uid);
  }
  const links: ScreenLink[] = [];
  for (const screen of project.screens) {
    for (const zone of ZONES) {
      zoneElements(screen.compact, zone, 'button').forEach((button, buttonIndex) => {
        const actions = Array.isArray(button?.Actions) ? button.Actions : [];
        for (const action of actions) {
          if (!LINK_TYPES.includes(action?.Type)) continue;
          // Una acción sin valor todavía no apunta a ninguna pantalla (REGLAS 6.3).
          if (!hasValue(action.Value)) continue;
          const toIndex = Number(action.Value);
          if (!Number.isFinite(toIndex)) continue;
          links.push({
            fromUid: screen.uid,
            toIndex,
            toUid: byIndex.get(toIndex) ?? null,
            type: action.Type as LinkType,
            zone,
            buttonIndex,
            label: String(button?.Text?.Text ?? '').trim(),
          });
        }
      });
    }
  }
  return links;
}

/** Acciones que terminan o regresan la navegación: una pantalla con ellas no es un callejón. */
const EXIT_TYPES = ['rewind', 'reset', 'finish'];

export interface NavNode {
  uid: string;
  index: number;
  id: string;
  /** Saltos desde la pantalla inicial; las que no se alcanzan van en la última columna. */
  column: number;
  row: number;
  start: boolean;
  reachable: boolean;
  /** Sin botones que lleven a otra pantalla ni que regresen o terminen. */
  deadEnd: boolean;
  incoming: number;
  outgoing: number;
}

/** Conexiones agrupadas: varios botones de una pantalla al mismo destino forman una arista. */
export interface NavEdge {
  key: string;
  fromUid: string;
  toUid: string | null;
  toIndex: number;
  type: LinkType;
  links: ScreenLink[];
}

export interface NavGraph {
  nodes: NavNode[];
  edges: NavEdge[];
  /** Index a los que apunta algún botón pero que ninguna pantalla tiene. */
  missing: number[];
  startUid: string | null;
  /** Columna donde quedan las pantallas que no se alcanzan desde la inicial (-1 si no hay). */
  unreachableColumn: number;
}

function hasExitAction(screen: PdtdScreen): boolean {
  return ZONES.some((zone) =>
    zoneElements(screen, zone, 'button').some((button) =>
      (Array.isArray(button?.Actions) ? button.Actions : []).some((action: { Type?: string }) =>
        EXIT_TYPES.includes(String(action?.Type)),
      ),
    ),
  );
}

/**
 * Grafo de navegación del proyecto. La pantalla inicial es la de menor Index; cada pantalla
 * queda en la columna de su distancia (en botones) desde la inicial.
 */
export function buildNavGraph(project: Project): NavGraph {
  const links = screenLinks(project);
  const edgeMap = new Map<string, NavEdge>();
  for (const link of links) {
    const key = `${link.fromUid}>${link.toIndex}>${link.type}`;
    const edge = edgeMap.get(key);
    if (edge) edge.links.push(link);
    else edgeMap.set(key, { key, fromUid: link.fromUid, toUid: link.toUid, toIndex: link.toIndex, type: link.type, links: [link] });
  }
  const edges = [...edgeMap.values()];

  const sorted = [...project.screens].sort((a, b) => Number(a.compact.Index) - Number(b.compact.Index));
  const startUid = sorted[0]?.uid ?? null;
  const depth = new Map<string, number>();
  if (startUid) {
    depth.set(startUid, 0);
    const queue = [startUid];
    while (queue.length) {
      const current = queue.shift() as string;
      for (const edge of edges) {
        if (edge.fromUid !== current || !edge.toUid || depth.has(edge.toUid)) continue;
        depth.set(edge.toUid, (depth.get(current) ?? 0) + 1);
        queue.push(edge.toUid);
      }
    }
  }
  const maxDepth = Math.max(-1, ...depth.values());
  const unreachableColumn = sorted.some((screen) => !depth.has(screen.uid)) ? maxDepth + 1 : -1;

  const rows = new Map<number, number>();
  const nodes: NavNode[] = sorted.map((screen) => {
    const reachable = depth.has(screen.uid);
    const column = reachable ? (depth.get(screen.uid) as number) : unreachableColumn;
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    const outgoing = edges.filter((edge) => edge.fromUid === screen.uid).length;
    return {
      uid: screen.uid,
      index: Number(screen.compact.Index),
      id: String(screen.compact.Id ?? ''),
      column,
      row,
      start: screen.uid === startUid,
      reachable,
      deadEnd: outgoing === 0 && !hasExitAction(screen.compact),
      incoming: edges.filter((edge) => edge.toUid === screen.uid && edge.fromUid !== screen.uid).length,
      outgoing,
    };
  });

  const missing = [...new Set(edges.filter((edge) => !edge.toUid).map((edge) => edge.toIndex))].sort((a, b) => a - b);
  return { nodes, edges, missing, startUid, unreachableColumn };
}

/** Cuántas acciones gotoScreen del proyecto apuntan al Index dado. */
export function countLinksTo(project: Project, index: number): number {
  return screenLinks(project).filter((link) => link.type === 'gotoScreen' && link.toIndex === index).length;
}

/**
 * Cambia en sitio las acciones gotoScreen de `screen` que apuntan a `from` para que apunten a `to`.
 * Conserva el tipo del valor original (número o texto). Devuelve cuántas cambió.
 */
export function retargetGotoScreen(screen: PdtdScreen, from: number, to: number): number {
  let changed = 0;
  for (const zone of ZONES) {
    for (const button of zoneElements(screen, zone, 'button')) {
      const actions = Array.isArray(button?.Actions) ? button.Actions : [];
      for (const action of actions) {
        if (action?.Type !== 'gotoScreen' || !hasValue(action.Value)) continue;
        if (Number(action.Value) !== from) continue;
        action.Value = typeof action.Value === 'string' ? String(to) : to;
        changed += 1;
      }
    }
  }
  return changed;
}
