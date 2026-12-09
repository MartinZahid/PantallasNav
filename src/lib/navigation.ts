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
