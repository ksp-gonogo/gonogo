import type { ReactNode } from "react";
import type { StreamFixture } from "../../src/test/setupStreamFixture";

/**
 * What a scene factory builds for one mount: the providers its widget needs
 * around it, and the steps that bring the widget to the state the scene shows.
 */
export interface ProbeScene {
  /** Puts the providers this scene's widget reads around `tree`, inside the probe's own stream provider. */
  wrap(tree: ReactNode): ReactNode;
  /** Runs once the fixture's emits have landed and the widget has subscribed; may drive the widget the way an operator does. */
  afterEmits?(root: HTMLElement): Promise<void>;
}

/** Builds a scene from the fixture's `_appScene` block, and the stream the mount runs on. */
export type ProbeSceneFactory = (
  scene: Record<string, unknown>,
  stream: StreamFixture | undefined,
) => ProbeScene;

const factories = new Map<string, ProbeSceneFactory>();

/**
 * Registers how a fixture whose `_appScene.kind` is `kind` mounts its widget.
 * For a widget that registers outside the components package and reads
 * providers only the app has, so the probe page cannot supply them itself.
 */
export function registerProbeScene(
  kind: string,
  factory: ProbeSceneFactory,
): void {
  factories.set(kind, factory);
}

/** The scene a fixture's `_appScene` block names, or `undefined` for a fixture with none. */
export function buildProbeScene(
  fixture: Record<string, unknown>,
  stream: StreamFixture | undefined,
): ProbeScene | undefined {
  const block = fixture._appScene as Record<string, unknown> | undefined;
  if (!block) return undefined;
  const kind = block.kind;
  const factory = typeof kind === "string" ? factories.get(kind) : undefined;
  if (!factory) {
    throw new Error(`Probe: no scene is registered for kind "${String(kind)}"`);
  }
  return factory(block, stream);
}
