import { create } from 'zustand';
import type { ElementKind, HeaderSettings, PdtdButton, ProfileId, Product, Project, ProjectScreen, ViewMode, ZoneId } from './types';
import { profileForId, profileForProject } from './lib/profiles';
import { convertProjectProfile } from './lib/convert';
import { loadLocalProject, localStorageFailureMessage, saveLocalProject } from './lib/storage';
import {
  clone,
  createProject,
  cajaFromProject,
  downloadJson,
  exportFileName,
  importProjectText,
  makeButton,
  makeScreenFromTemplate,
  clampHeaderHeight,
  headerDefaultsFor,
  setScreenHeader,
  fitHeaderElements,
  makeZoneText,
  zoneElements,
  nextScreenIndex,
  parseProducts,
  type TemplateId,
  uid,
  webFromProject,
} from './lib/pdtd';
import { countLinksTo, retargetGotoScreen } from './lib/navigation';

interface EditorState {
  project: Project | null;
  previewProject: Project | null;
  clipboardButton: PdtdButton | null;
  history: Project[];
  future: Project[];
  view: ViewMode;
  scale: number;
  snap: boolean;
  showGrid: boolean;
  message: string | null;
  templateOpen: boolean;
  productsOpen: boolean;
  /** Plano para el que se está pidiendo confirmar un proyecto nuevo. */
  pendingNewProfile: ProfileId | null;
  requestNewProject: (profileId: ProfileId | null) => void;
  setView: (view: ViewMode) => void;
  setScale: (scale: number) => void;
  toggleSnap: () => void;
  toggleGrid: () => void;
  setMessage: (message: string | null) => void;
  setTemplateOpen: (open: boolean) => void;
  setProductsOpen: (open: boolean) => void;
  newProject: (profileId?: ProfileId) => void;
  previewProfile: (profileId: ProfileId) => void;
  applyPreview: () => void;
  cancelPreview: () => void;
  importText: (text: string, fileName: string) => void;
  loadLocal: () => void;
  saveLocal: () => void;
  importProducts: (rows: unknown[][]) => void;
  setName: (name: string) => void;
  selectScreen: (screenUid: string) => void;
  selectButton: (index: number | null, zone?: ZoneId, kind?: ElementKind) => void;
  updateButton: (screenUid: string, index: number, patch: Partial<PdtdButton>, record?: boolean) => void;
  updateScreen: (screenUid: string, patch: { Id?: string; Index?: number }, record?: boolean) => void;
  settleScreenIndex: (screenUid: string, from: number) => void;
  updateZone: (screenUid: string, zone: ZoneId, patch: { BackColor?: string; Height?: number }, record?: boolean) => void;
  addZoneElement: (zone: ZoneId, kind: ElementKind) => void;
  applyProjectChange: (
    next: Project,
    options?: { message?: string; selectedScreenUid?: string; selectedButtonIndex?: number | null },
  ) => void;
  addScreen: (template: TemplateId, title: string, header?: HeaderSettings) => void;
  setHeader: (screenUid: string, enabled: boolean, height: number) => void;
  applyHeaderToAll: (enabled: boolean, height: number) => void;
  settleHeader: (screenUid: string) => void;
  duplicateScreen: (screenUid: string) => void;
  deleteScreen: (screenUid: string) => void;
  moveScreen: (screenUid: string, direction: -1 | 1) => void;
  addButton: () => void;
  duplicateButton: (screenUid: string, index: number) => void;
  copyButton: (screenUid: string, index: number) => void;
  pasteButton: (screenUid: string) => void;
  deleteButton: (screenUid: string, index: number) => void;
  moveButtonLayer: (screenUid: string, index: number, direction: -1 | 1) => void;
  beginTransaction: () => void;
  nudgeButton: (screenUid: string, index: number, dx: number, dy: number) => void;
  undo: () => void;
  redo: () => void;
  exportWeb: () => void;
  exportCaja: () => void;
  projectFromLocal: () => Project | null;
}

const HISTORY_LIMIT = 60;
const NUDGE_WINDOW_MS = 600;

let nudgeSession: { key: string; at: number } | null = null;

// Proyecto al empezar una edición continua (arrastre, escribir en un campo). Se guarda en el
// historial solo cuando llega el primer cambio real; seleccionar o enfocar sin cambiar nada
// no gasta un paso ni borra el rehacer.
let pendingSnapshot: Project | null = null;

function commitPending(state: EditorState): Partial<Pick<EditorState, 'history' | 'future'>> {
  if (!pendingSnapshot) return {};
  const snapshot = pendingSnapshot;
  pendingSnapshot = null;
  return pushHistory(state, snapshot);
}

function screenOf(project: Project, screenUid: string): ProjectScreen {
  const screen = project.screens.find((item) => item.uid === screenUid);
  if (!screen) throw new Error('Pantalla no encontrada.');
  return screen;
}

function screenCopy(project: Project, screenUid: string): { project: Project; screen: ProjectScreen } | null {
  const at = project.screens.findIndex((item) => item.uid === screenUid);
  if (at < 0) return null;
  const screen = clone(project.screens[at]);
  const screens = project.screens.slice();
  screens[at] = screen;
  return { project: { ...project, screens }, screen };
}

/** Lista (botones o textos) a la que apunta la selección actual del proyecto. */
function selectedList(project: Project, screen: ProjectScreen): any[] {
  return zoneElements(screen.compact, project.selectedZone ?? 'Body', project.selectedKind ?? 'button');
}

// El historial guarda referencias: todos los cambios crean un proyecto nuevo antes de
// modificar, así las imágenes en base64 se comparten entre pasos en vez de duplicarse.
function pushHistory(state: EditorState, project: Project): Pick<EditorState, 'history' | 'future'> {
  pendingSnapshot = null;
  return {
    history: [...state.history, project].slice(-HISTORY_LIMIT),
    future: [],
  };
}

export const useEditor = create<EditorState>((set, get) => ({
  project: null,
  previewProject: null,
  clipboardButton: null,
  history: [],
  future: [],
  view: 'editor',
  scale: 0.9,
  snap: true,
  showGrid: false,
  message: null,
  templateOpen: false,
  productsOpen: false,
  pendingNewProfile: null,

  requestNewProject: (pendingNewProfile) => set({ pendingNewProfile }),

  setView: (view) => set({ view }),
  setScale: (scale) => set({ scale: Math.min(1.4, Math.max(0.4, scale)) }),
  toggleSnap: () => set((state) => ({ snap: !state.snap })),
  toggleGrid: () => set((state) => ({ showGrid: !state.showGrid })),
  setMessage: (message) => set({ message }),
  setTemplateOpen: (templateOpen) => set({ templateOpen }),
  setProductsOpen: (productsOpen) => set({ productsOpen }),

  newProject: (profileId = '1280') =>
    set({
      project: createProject(undefined, profileId),
      previewProject: null,
      pendingNewProfile: null,
      history: [],
      future: [],
      view: 'editor',
      message: `Proyecto ${profileForId(profileId).short} creado.`,
    }),

  previewProfile: (profileId) => {
    const source = get().project;
    if (!source) return;
    if (profileForProject(source).id === profileId) {
      set({ previewProject: null, message: 'Vista previa cancelada.' });
      return;
    }
    const previewProject = convertProjectProfile(source, profileId);
    set({
      previewProject,
      view: 'caja',
      message: `Vista previa ${profileForId(profileId).short}; aún no está aplicada.`,
    });
  },

  applyPreview: () => {
    const state = get();
    if (!state.project || !state.previewProject) return;
    set({
      ...pushHistory(state, state.project),
      project: state.previewProject,
      previewProject: null,
      view: 'caja',
      message: 'Diseño convertido al nuevo plano.',
    });
  },

  cancelPreview: () => {
    if (!get().previewProject) return;
    set({ previewProject: null, view: 'editor', message: 'Vista previa cancelada.' });
  },

  importText: (text, fileName) =>
    set((state) => {
      try {
        const project = importProjectText(text, fileName);
        // El proyecto anterior queda en el historial: un archivo equivocado se deshace con Ctrl+Z.
        return {
          project,
          previewProject: null,
          pendingNewProfile: null,
          ...(state.project ? pushHistory(state, state.project) : { history: [], future: [] }),
          view: 'editor',
          message: `Importado: ${project.screens.length} pantallas · plano ${profileForProject(project).label}.`,
        };
      } catch (error) {
        return { ...state, message: error instanceof Error ? error.message : 'No se pudo importar.' };
      }
    }),

  saveLocal: () => {
    const project = get().project;
    if (!project) return;
    try {
      saveLocalProject(project);
      set({ message: `Guardado localmente en este navegador (${profileForProject(project).id}).` });
    } catch (error) {
      set({ message: `No se pudo guardar: ${localStorageFailureMessage(error)}.` });
    }
  },

  projectFromLocal: () => loadLocalProject(),

  loadLocal: () => {
    const project = get().projectFromLocal();
    if (!project) {
      set({ message: 'No hay proyecto guardado.' });
      return;
    }
    const current = get().project;
    set({
      project,
      previewProject: null,
      ...(current ? pushHistory(get(), current) : { history: [], future: [] }),
      view: 'editor',
      message: current ? 'Proyecto recuperado. Ctrl+Z vuelve al que tenías abierto.' : 'Proyecto recuperado.',
    });
  },

  setName: (name) =>
    set((state) => {
      if (!state.project) return state;
      return { project: { ...state.project, name } };
    }),

  importProducts: (rows) => {
    const project = get().project;
    if (!project) return;
    const products = parseProducts(rows as unknown[][]);
    const historyPatch = pushHistory(get(), project);
    set({
      ...historyPatch,
      project: { ...project, products },
      message: products.length
        ? `Productos importados: ${products.length}.`
        : 'No encontré productos en el archivo.',
    });
  },

  selectScreen: (screenUid) =>
    set((state) => {
      if (state.previewProject) {
        return {
          previewProject: {
            ...state.previewProject,
            selectedScreenUid: screenUid,
            selectedButtonIndex: null,
            selectedZone: 'Body',
            selectedKind: 'button',
          },
        };
      }
      if (!state.project) return state;
      const project: Project = {
        ...state.project,
        selectedScreenUid: screenUid,
        selectedButtonIndex: null,
        selectedZone: 'Body',
        selectedKind: 'button',
      };
      return { project };
    }),

  selectButton: (index, zone, kind) =>
    set((state) => {
      const target = state.previewProject ?? state.project;
      if (!target) return state;
      // Sin zona explícita se conserva la actual; al deseleccionar se vuelve al cuerpo.
      const selection = {
        selectedButtonIndex: index,
        selectedZone: index === null ? 'Body' as ZoneId : zone ?? target.selectedZone ?? 'Body',
        selectedKind: index === null ? 'button' as ElementKind : kind ?? (zone ? 'button' : target.selectedKind ?? 'button'),
      };
      if (state.previewProject) return { previewProject: { ...state.previewProject, ...selection } };
      return { project: { ...target, ...selection } };
    }),

  beginTransaction: () => {
    nudgeSession = null;
    pendingSnapshot = get().project;
  },

  nudgeButton: (screenUid, index, dx, dy) =>
    set((state) => {
      if (!state.project) return state;
      const project = state.project;
      const copy = screenCopy(project, screenUid);
      if (!copy) return state;
      const button = selectedList(project, copy.screen)[index];
      if (!button) return state;
      const key = `${screenUid}:${project.selectedZone ?? 'Body'}:${project.selectedKind ?? 'button'}:${index}`;
      const now = Date.now();
      const historyPatch =
        nudgeSession && nudgeSession.key === key && now - nudgeSession.at <= NUDGE_WINDOW_MS
          ? {}
          : pushHistory(state, project);
      nudgeSession = { key, at: now };
      button.X = Number(button.X) + dx;
      button.Y = Number(button.Y) + dy;
      return {
        ...historyPatch,
        project: { ...copy.project, selectedScreenUid: screenUid, selectedButtonIndex: index },
      };
    }),

  updateButton: (screenUid, index, patch, record = false) =>
    set((state) => {
      if (!state.project) return state;
      const project = state.project;
      const copy = screenCopy(project, screenUid);
      if (!copy) return state;
      const button = selectedList(project, copy.screen)[index];
      if (!button) return state;
      const historyPatch = record ? pushHistory(state, project) : commitPending(state);
      if (project.selectedKind === 'text') {
        // Un texto de zona es plano: Text, Color, BackColor, TextAlign y Font viven en la raíz.
        if (patch.Text) {
          const { Text, Color, BackColor, TextAlign, Font } = patch.Text;
          if (typeof Text === 'string') button.Text = Text;
          if (typeof Color === 'string') button.Color = Color;
          if (typeof BackColor === 'string') button.BackColor = BackColor;
          if (typeof TextAlign === 'string') button.TextAlign = TextAlign;
          if (Font) button.Font = { ...button.Font, ...Font };
        }
      } else {
        if (patch.Text) button.Text = { ...button.Text, ...patch.Text };
        if (patch.Icon) button.Icon = { ...button.Icon, ...patch.Icon };
        if (patch.Actions) button.Actions = patch.Actions;
      }
      // Un campo vacío o inválido llega como NaN: se ignora. El tamaño mínimo es 20 px (REGLAS 8.2).
      if (Number.isFinite(patch.X)) button.X = patch.X;
      if (Number.isFinite(patch.Y)) button.Y = patch.Y;
      if (Number.isFinite(patch.Width)) button.Width = Math.max(20, patch.Width as number);
      if (Number.isFinite(patch.Height)) button.Height = Math.max(20, patch.Height as number);
      return {
        ...historyPatch,
        project: { ...copy.project, selectedScreenUid: screenUid, selectedButtonIndex: index },
      };
    }),

  updateZone: (screenUid, zone, patch, record = false) =>
    set((state) => {
      if (!state.project) return state;
      const project = state.project;
      const copy = screenCopy(project, screenUid);
      if (!copy) return state;
      const historyPatch = record ? pushHistory(state, project) : commitPending(state);
      const compact = copy.screen.compact;
      if (typeof patch.BackColor === 'string') compact[zone].BackColor = patch.BackColor;
      if (typeof patch.Height === 'number' && Number.isFinite(patch.Height) && zone !== 'Body') {
        // El alto total de la pantalla se conserva: lo que gana una zona lo cede el cuerpo.
        const previous = Number(compact[zone].Height) || 0;
        const bodyHeight = Number(compact.Body.Height) || 0;
        // El encabezado activo no baja a 0 desde el campo de alto; para quitarlo está el interruptor.
        const floor = zone === 'Header' && previous > 0 ? 1 : 0;
        const next = Math.max(floor, Math.min(patch.Height, previous + bodyHeight - 20));
        compact[zone].Height = next;
        compact.Body.Height = Math.round((bodyHeight - (next - previous)) * 100) / 100;
      }
      return { ...historyPatch, project: copy.project };
    }),

  addZoneElement: (zone, kind) => {
    const project = get().project;
    if (!project?.selectedScreenUid || get().previewProject) return;
    const next = clone(project);
    const screen = next.screens.find((item) => item.uid === project.selectedScreenUid);
    if (!screen) return;
    const zoneData = screen.compact[zone];
    if (zone !== 'Body' && !(Number(zoneData.Height) > 0)) {
      const height = 70;
      zoneData.Height = height;
      screen.compact.Body.Height = Math.max(20, Number(screen.compact.Body.Height) - height);
    }
    const zoneHeight = Math.max(20, Number(zoneData.Height) || 70);
    const list = zoneElements(screen.compact, zone, kind);
    if (kind === 'text') {
      list.push(
        makeZoneText(screen.compact.Id.toUpperCase(), {
          X: Math.round(profileForProject(project).visibleWidth / 4),
          Width: Math.round(profileForProject(project).visibleWidth / 2),
          Height: zoneHeight,
        }),
      );
    } else {
      const side = zone === 'Body' ? 100 : Math.min(60, zoneHeight);
      list.push(
        makeButton('', {
          X: 8 + (list.length % 5) * 12,
          Y: 0,
          Width: side,
          Height: side,
        }),
      );
    }
    next.selectedZone = zone;
    next.selectedKind = kind;
    next.selectedButtonIndex = list.length - 1;
    set({
      ...pushHistory(get(), project),
      project: next,
      message: kind === 'text' ? 'Texto agregado.' : 'Botón agregado.',
    });
  },

  updateScreen: (screenUid, patch, record = false) =>
    set((state) => {
      if (!state.project) return state;
      const project = state.project;
      const copy = screenCopy(project, screenUid);
      if (!copy) return state;
      const historyPatch = record ? pushHistory(state, project) : commitPending(state);
      if (Number.isFinite(patch.Index)) copy.screen.compact.Index = patch.Index as number;
      if (typeof patch.Id === 'string') copy.screen.compact.Id = patch.Id;
      return { ...historyPatch, project: copy.project };
    }),

  // Al terminar de escribir el índice: si choca con otra pantalla o no es válido se regresa al
  // anterior; si cambió, los gotoScreen que apuntaban al anterior pasan al nuevo (REGLAS 4.1).
  settleScreenIndex: (screenUid, from) =>
    set((state) => {
      if (!state.project) return state;
      const screen = state.project.screens.find((item) => item.uid === screenUid);
      if (!screen) return state;
      const to = Number(screen.compact.Index);
      if (to === from) return state;
      const taken = state.project.screens.some((item) => item.uid !== screenUid && Number(item.compact.Index) === to);
      if (!Number.isInteger(to) || to < 1 || taken) {
        const copy = screenCopy(state.project, screenUid);
        if (!copy) return state;
        copy.screen.compact.Index = from;
        return {
          project: copy.project,
          message: taken ? `El índice ${to} ya lo usa otra pantalla; se dejó en ${from}.` : `Índice no válido; se dejó en ${from}.`,
        };
      }
      let changed = 0;
      const screens = state.project.screens.map((item) => {
        const copy = clone(item);
        const count = retargetGotoScreen(copy.compact, from, to);
        changed += count;
        return count ? copy : item;
      });
      return {
        project: { ...state.project, screens },
        message: changed
          ? `Índice ${from} → ${to}. ${changed} ${changed === 1 ? 'botón actualizado' : 'botones actualizados'} para seguir apuntando a esta pantalla.`
          : `Índice ${from} → ${to}.`,
      };
    }),

  applyProjectChange: (next, options = {}) =>
    set((state) => {
      if (!state.project || state.previewProject) return state;
      const project = clone(next);
      const selectedScreenUid =
        options.selectedScreenUid ??
        project.screens.find((screen) => screen.uid === project.selectedScreenUid)?.uid ??
        project.screens[0]?.uid ??
        null;
      const selectedScreen = project.screens.find((screen) => screen.uid === selectedScreenUid);
      const requestedIndex = options.selectedButtonIndex;
      const selectedButtonIndex =
        requestedIndex === null
          ? null
          : typeof requestedIndex === 'number' && selectedScreen
            ? Math.max(0, Math.min(requestedIndex, selectedScreen.compact.Body.Buttons.length - 1))
            : selectedScreen
              ? 0
              : null;
      project.selectedScreenUid = selectedScreenUid;
      project.selectedButtonIndex = selectedButtonIndex;
      project.selectedZone = 'Body';
      project.selectedKind = 'button';
      return {
        ...pushHistory(state, state.project),
        project,
        previewProject: null,
        view: 'editor',
        message: options.message ?? 'Cambios aplicados.',
      };
    }),

  setHeader: (screenUid, enabled, height) => {
    const project = get().project;
    if (!project || get().previewProject) return;
    const copy = screenCopy(project, screenUid);
    if (!copy) return;
    setScreenHeader(copy.screen.compact, enabled, height, profileForProject(project));
    const next: Project = {
      ...copy.project,
      selectedButtonIndex: null,
      selectedZone: 'Body',
      selectedKind: 'button',
      headerDefaults: { enabled, height: clampHeaderHeight(height) },
    };
    set({
      ...pushHistory(get(), project),
      project: next,
      message: enabled ? 'Encabezado activado.' : 'Encabezado quitado. Usa Ctrl+Z para recuperarlo.',
    });
  },

  // Al terminar de escribir el alto: se lleva a un valor válido y se ajustan sus elementos.
  settleHeader: (screenUid) =>
    set((state) => {
      if (!state.project) return state;
      const copy = screenCopy(state.project, screenUid);
      if (!copy) return state;
      const compact = copy.screen.compact;
      const current = Number(compact.Header.Height) || 0;
      if (current <= 0) return state;
      const height = clampHeaderHeight(current);
      if (height !== current) {
        compact.Body.Height = Math.max(20, Math.round((Number(compact.Body.Height) + current - height) * 100) / 100);
        compact.Header.Height = height;
      }
      fitHeaderElements(compact);
      return { project: { ...copy.project, headerDefaults: { enabled: true, height } } };
    }),

  applyHeaderToAll: (enabled, height) => {
    const project = get().project;
    if (!project || get().previewProject) return;
    const next = clone(project);
    for (const screen of next.screens) setScreenHeader(screen.compact, enabled, height, profileForProject(project));
    next.selectedButtonIndex = null;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    next.headerDefaults = { enabled, height: clampHeaderHeight(height) };
    set({
      ...pushHistory(get(), project),
      project: next,
      message: enabled
        ? `Encabezado de ${clampHeaderHeight(height)} px aplicado a ${next.screens.length} pantallas.`
        : `Encabezado quitado de ${next.screens.length} pantallas. Usa Ctrl+Z para recuperarlo.`,
    });
  },

  addScreen: (template, title, header) => {
    const project = get().project;
    if (!project) return;
    const index = nextScreenIndex(project);
    const profile = profileForProject(project);
    const headerSettings = profile.cajaOnly ? header ?? headerDefaultsFor(project) : undefined;
    const compact = makeScreenFromTemplate(
      template,
      index,
      title || `PANTALLA ${index}`,
      profile,
      headerSettings,
    );
    const screen: ProjectScreen = { uid: uid('screen'), compact };
    const next = clone(project);
    if (headerSettings) next.headerDefaults = { ...headerSettings, height: clampHeaderHeight(headerSettings.height) };
    next.screens.push(screen);
    next.selectedScreenUid = screen.uid;
    next.selectedButtonIndex = compact.Body.Buttons.length ? 0 : null;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    set({ ...pushHistory(get(), project), project: next, templateOpen: false, message: `Pantalla ${index} creada.` });
  },

  duplicateScreen: (screenUid) => {
    const project = get().project;
    if (!project) return;
    const source = screenOf(project, screenUid);
    const index = nextScreenIndex(project);
    const compact = clone(source.compact);
    compact.Index = index;
    compact.Id = `${source.compact.Id}_${index}`;
    const screen: ProjectScreen = {
      uid: uid('screen'),
      compact,
      webRaw: source.webRaw ? clone(source.webRaw) : undefined,
    };
    if (screen.webRaw) {
      screen.webRaw.Index = index;
      screen.webRaw.Id = compact.Id;
    }
    const next = clone(project);
    const at = next.screens.findIndex((item) => item.uid === screenUid);
    next.screens.splice(at + 1, 0, screen);
    next.selectedScreenUid = screen.uid;
    next.selectedButtonIndex = null;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    set({ ...pushHistory(get(), project), project: next, message: 'Pantalla duplicada.' });
  },

  deleteScreen: (screenUid) => {
    const project = get().project;
    if (!project) return;
    if (project.screens.length <= 1) {
      set({ message: 'Debe existir al menos una pantalla.' });
      return;
    }
    const at = project.screens.findIndex((item) => item.uid === screenUid);
    if (at < 0) return;
    const removedIndex = Number(project.screens[at].compact.Index);
    const next = clone(project);
    next.screens.splice(at, 1);
    next.selectedScreenUid = next.screens[Math.max(0, at - 1)]?.uid ?? null;
    next.selectedButtonIndex = null;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    // Los botones que llevaban a esta pantalla se conservan (solo cambia lo que el usuario
    // editó, REGLAS 2.5) pero se avisa: Validación los marca como error.
    const orphans = countLinksTo(next, removedIndex);
    set({
      ...pushHistory(get(), project),
      project: next,
      message: orphans
        ? `Pantalla eliminada. ${orphans} ${orphans === 1 ? 'botón apuntaba' : 'botones apuntaban'} a ella: revísalos en Validación o en el Mapa. Ctrl+Z la recupera.`
        : 'Pantalla eliminada.',
    });
  },

  moveScreen: (screenUid, direction) => {
    const project = get().project;
    if (!project) return;
    const next = clone(project);
    const at = next.screens.findIndex((item) => item.uid === screenUid);
    const to = at + direction;
    if (at < 0 || to < 0 || to >= next.screens.length) return;
    const [item] = next.screens.splice(at, 1);
    next.screens.splice(to, 0, item);
    set({ ...pushHistory(get(), project), project: next });
  },

  addButton: () => {
    const project = get().project;
    if (!project?.selectedScreenUid) return;
    const screen = screenOf(project, project.selectedScreenUid);
    const small = Boolean(profileForProject(project).cajaOnly);
    const button = makeButton('NUEVO BOTON', {
      X: 20 + (screen.compact.Body.Buttons.length % 5) * 20,
      Y: (small ? 20 : 118) + (screen.compact.Body.Buttons.length % 5) * 20,
      ...(small ? { Width: 100, Height: 100 } : {}),
    });
    const next = clone(project);
    const nextScreen = next.screens.find((item) => item.uid === project.selectedScreenUid);
    if (!nextScreen) return;
    nextScreen.compact.Body.Buttons.push(button);
    next.selectedButtonIndex = nextScreen.compact.Body.Buttons.length - 1;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    set({ ...pushHistory(get(), project), project: next, message: 'Botón agregado.' });
  },

  duplicateButton: (screenUid, index) => {
    const project = get().project;
    if (!project) return;
    const next = clone(project);
    const screen = next.screens.find((item) => item.uid === screenUid);
    if (!screen) return;
    const list = selectedList(next, screen);
    const source = list[index];
    if (!source) return;
    const button = clone(source);
    button.X += 10;
    if (next.selectedZone === undefined || next.selectedZone === 'Body') button.Y += 10;
    list.splice(index + 1, 0, button);
    next.selectedButtonIndex = index + 1;
    set({ ...pushHistory(get(), project), project: next, message: 'Botón duplicado.' });
  },

  copyButton: (screenUid, index) => {
    const project = get().project;
    if (!project || get().previewProject) return;
    const screen = project.screens.find((item) => item.uid === screenUid);
    if (project.selectedKind === 'text') {
      set({ message: 'Los textos del encabezado se duplican con Ctrl+D.' });
      return;
    }
    const source = screen ? selectedList(project, screen)[index] : undefined;
    if (!source) return;
    set({
      clipboardButton: clone(source),
      message: `Botón copiado: ${source.Text.Text || 'sin texto'}.`,
    });
  },

  pasteButton: (screenUid) => {
    const state = get();
    if (!state.project || state.previewProject || !state.clipboardButton) return;
    const next = clone(state.project);
    const screen = next.screens.find((item) => item.uid === screenUid);
    if (!screen) return;
    const button = clone(state.clipboardButton);
    delete button.__index;
    button.X = Number(button.X) + 10;
    button.Y = Number(button.Y) + 10;
    // Se pega en la zona seleccionada (cuerpo por defecto); los textos no admiten botones.
    const zone: ZoneId = next.selectedZone ?? 'Body';
    const list = zoneElements(screen.compact, zone, 'button');
    const selected =
      next.selectedScreenUid === screenUid && next.selectedKind !== 'text' ? next.selectedButtonIndex : null;
    const at = selected === null || selected === undefined ? list.length : Math.min(selected + 1, list.length);
    list.splice(at, 0, button);
    next.selectedZone = zone;
    next.selectedKind = 'button';
    next.selectedScreenUid = screenUid;
    next.selectedButtonIndex = at;
    set({ ...pushHistory(state, state.project), project: next, message: 'Botón pegado.' });
  },

  deleteButton: (screenUid, index) => {
    const project = get().project;
    if (!project) return;
    const next = clone(project);
    const screen = next.screens.find((item) => item.uid === screenUid);
    if (!screen) return;
    selectedList(next, screen).splice(index, 1);
    next.selectedButtonIndex = null;
    next.selectedZone = 'Body';
    next.selectedKind = 'button';
    set({ ...pushHistory(get(), project), project: next, message: 'Botón eliminado.' });
  },

  moveButtonLayer: (screenUid, index, direction) => {
    const project = get().project;
    if (!project) return;
    const next = clone(project);
    const screen = next.screens.find((item) => item.uid === screenUid);
    if (!screen) return;
    const buttons = selectedList(next, screen);
    const to = index + direction;
    if (index < 0 || to < 0 || to >= buttons.length) return;
    const [button] = buttons.splice(index, 1);
    buttons.splice(to, 0, button);
    next.selectedButtonIndex = to;
    set({ ...pushHistory(get(), project), project: next });
  },

  undo: () => {
    nudgeSession = null;
    set((state) => {
      if (!state.project || !state.history.length || state.previewProject) return state;
      const previous = state.history[state.history.length - 1];
      return {
        project: previous,
        history: state.history.slice(0, -1),
        future: [state.project, ...state.future].slice(0, HISTORY_LIMIT),
      };
    });
  },

  redo: () => {
    nudgeSession = null;
    set((state) => {
      if (!state.project || !state.future.length || state.previewProject) return state;
      const next = state.future[0];
      return {
        project: next,
        history: [...state.history, state.project].slice(-HISTORY_LIMIT),
        future: state.future.slice(1),
      };
    });
  },

  exportWeb: () => {
    if (get().previewProject) {
      set({ message: 'Convierte la vista previa antes de exportar.' });
      return;
    }
    const project = get().project;
    if (!project) return;
    if (profileForProject(project).cajaOnly) {
      set({ message: 'El plano 1024 × 768 solo se exporta como Caja.' });
      return;
    }
    downloadJson(webFromProject(project), exportFileName(project, 'web'));
    set({ message: 'Web exportado. Impórtalo en Point y verifica la Caja resultante.' });
  },

  exportCaja: () => {
    if (get().previewProject) {
      set({ message: 'Convierte la vista previa antes de exportar.' });
      return;
    }
    const project = get().project;
    if (!project) return;
    downloadJson(cajaFromProject(project), exportFileName(project, 'caja'));
    set({ message: 'Caja exportada.' });
  },
}));

export type { Product };
