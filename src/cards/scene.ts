// The three fixed "figure card" shots, independent of the visitor's turntable.
//
// A card is signed at whatever angle the visitor happens to be holding, but the
// three panels are always drawn from these canonical angles and cameras so the
// printed card reads the same every time. Rendering happens on a private
// renderer, never on the live canvas, so signing or rotating can't make the
// narrated view jump.

import type { RenderState, Step } from "../core/renderer";

export interface CardPanelSpec {
  key: "whole" | "guard" | "impeller";
  step: Step;
  /** Turntable angle used for the still (radians). */
  angle: number;
  guardOpen: number;
  focus: number;
  camera: { eye: [number, number, number]; target: [number, number, number]; fovY: number };
}

// Front three-quarter views. The whole/guard shots sit a little high and to the
// right so the handle/eye and the guard rim both read; the impeller shot moves
// in close and slightly off-axis so the front shroud ring doesn't occlude the
// blades (they stay countable). Cameras are pulled back enough that the whole
// guard and its accessories stay inside the frame with margin.
const WHOLE: CardPanelSpec["camera"] = { eye: [1.25, 0.7, 3.75], target: [0, 0.05, 0.08], fovY: 0.66 };
const GUARD: CardPanelSpec["camera"] = { eye: [1.2, 0.75, 3.65], target: [0.05, 0.05, 0.08], fovY: 0.68 };
const IMPELLER: CardPanelSpec["camera"] = { eye: [0.7, 0.46, 2.35], target: [0, 0.0, 0.24], fovY: 0.68 };

export const CARD_PANELS: readonly CardPanelSpec[] = [
  { key: "whole", step: 0, angle: 0.34, guardOpen: 0, focus: 0, camera: WHOLE },
  { key: "guard", step: 1, angle: 0.18, guardOpen: 1, focus: 0, camera: GUARD },
  { key: "impeller", step: 2, angle: -0.22, guardOpen: 1, focus: 1, camera: IMPELLER },
];

export function cardRenderState(model: "A" | "B", panel: CardPanelSpec): RenderState {
  return {
    model,
    step: panel.step,
    angle: panel.angle,
    guardOpen: panel.guardOpen,
    presence: 1,
    focus: panel.focus,
    camera: panel.camera,
  };
}

export const PANEL_PIXELS = { width: 360, height: 240 } as const;
