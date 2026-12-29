import type { TourTarget } from "@ksp-gonogo/core";

export type TourId = "dashboard" | "planning";

/** One thing a step can point at, with the words for the screen it is drawn on. */
export interface TourPoint {
  target: TourTarget;
  body: string;
}

export interface TourStep {
  title: string;
  /** What to point at, best first: the first one on screen is used, with its own words. */
  at: readonly TourPoint[];
  /** The words when none of them is on screen, shown in a card that points at nothing. */
  otherwise: string;
  /** What a card that points at nothing is kept under, while it is drawn. */
  under?: TourTarget;
  /** Goes on to the next step when another of one of these is drawn, which is how the operator doing what the step says is noticed. */
  nextOnNew?: readonly TourTarget[];
  /** Goes on once this screen has saved layouts, or once a widget is added, which also passes over a step that asks for one. */
  nextOnce?: "layouts" | "widget";
  /** Left out, and not counted, on a screen that does not host the game: the step is about a setting the host owns. */
  hostOnly?: true;
}

/** The sheet lowered on a phone, or the pane minimised on a wide screen, hides what most Planning steps point at. */
const RAISE_PANE: TourPoint = {
  target: "pane-raise",
  body: "Flight Plan is in this pane. Press here to open it.",
};

export const TOURS: Readonly<Record<TourId, readonly TourStep[]>> = {
  dashboard: [
    {
      title: "Your dashboard",
      at: [],
      otherwise:
        "This screen shows the flight through widgets. You choose which widgets are on it and where they go. Your layout saves by itself. To manage your layouts, open the menu and press Dashboard layouts.",
      under: "empty-notice",
    },
    {
      title: "Sharing logs (optional)",
      at: [
        {
          target: "empty-analytics",
          body: "This is optional, and off unless you turn it on. It sends anonymous logs and errors to the developer, which helps them find the cause if you have a problem. You can change it at any time in Settings, under General.",
        },
      ],
      otherwise:
        "This is optional, and off unless you turn it on in Settings, under General. It sends anonymous logs and errors to the developer, which helps them find the cause if you have a problem. You can change it at any time.",
      hostOnly: true,
    },
    {
      title: "Default layouts",
      at: [
        {
          target: "empty-default-layouts",
          body: "Press Add default layouts. It adds a layout for flight, one for Planning and one for the Space Center. This screen changes layout when the game changes scene.",
        },
        {
          target: "menu",
          body: "This screen has a layout. To change to another one or make your own, open this menu and press Dashboard layouts.",
        },
      ],
      otherwise:
        "This screen has a layout. To change to another one or make your own, open the menu and press Dashboard layouts.",
      nextOnce: "layouts",
    },
    {
      title: "Add a widget",
      at: [
        {
          target: "empty-add-widget",
          body: "Press Add a widget, then press the one you want in the list.",
        },
        {
          target: "menu",
          body: "Now add a widget of your own. Open this menu and press Add widget, then press the one you want in the list.",
        },
      ],
      otherwise:
        "Now add a widget of your own. Open the menu at the bottom right and press Add widget, then press the one you want in the list.",
      nextOnce: "widget",
    },
    {
      title: "Move and resize",
      at: [
        {
          target: "widget-bar",
          body: "Point at a widget and this bar shows. Drag the bar to move the widget. Drag a corner or the middle of an edge to resize it.",
        },
        {
          target: "widget-options",
          body: "Press this button to move a widget up or down, change its size or remove it.",
        },
      ],
      otherwise:
        "Each widget has a bar above it with the controls that move it and remove it.",
    },
    {
      title: "Widget settings",
      at: [
        {
          target: "widget-gear",
          body: "The gear opens a widget's settings. Under Inputs you can bind its controls to a key or a joystick.",
        },
      ],
      otherwise:
        "A widget with settings has a gear above it. Under Inputs you can bind its controls to a key or a joystick.",
    },
    {
      title: "GO/NO-GO",
      at: [
        {
          target: "poll",
          body: "Each station votes GO or NO-GO, and the votes show here. When every station is GO, the countdown starts.",
        },
        {
          target: "poll-settings",
          body: "Each station votes GO or NO-GO. When every station is GO, the countdown starts. Choose here what happens when it ends.",
        },
      ],
      otherwise:
        "In flight, each station votes GO or NO-GO, and the votes show at the top of this screen. When every station is GO, the countdown starts.",
    },
    {
      title: "Add a station",
      at: [
        {
          target: "menu",
          body: "A station is another screen that joins this one. Open this menu and press Invite for the address and code. To see this tour again, open Settings, then Help.",
        },
      ],
      otherwise:
        "A station is another screen that joins this one. Open the menu and press Invite for the address and code. To see this tour again, open Settings, then Help.",
    },
  ],
  planning: [
    {
      title: "Planning",
      at: [
        {
          target: "pane",
          body: "Planning predicts the flight before you fly it. While it is open, the widgets on this screen show the predicted flight.",
        },
        RAISE_PANE,
        {
          target: "plan-flight",
          body: "Planning predicts the flight before you fly it. Press Plan to open it.",
        },
      ],
      otherwise:
        "Planning predicts the flight before you fly it. Open it with the Plan button at the top of this screen, in the editor or in flight.",
    },
    {
      title: "Flight Plan",
      at: [
        {
          target: "new-plan",
          body: "A Flight Plan is the list of steps the craft will fly, in order. Press New plan to start one.",
        },
        RAISE_PANE,
      ],
      otherwise:
        "A Flight Plan is the list of steps the craft will fly, in order. It is in the pane that opens with Planning.",
      nextOnNew: ["add-step"],
    },
    {
      title: "Add a step",
      at: [
        {
          target: "add-step",
          body: "Open Add step and press a step, such as Reach orbit. It goes at the end of the plan. Press a step's name to change it.",
        },
        {
          target: "new-plan",
          body: "Press New plan first, then add steps to it.",
        },
        RAISE_PANE,
      ],
      otherwise:
        "Steps are added to a Flight Plan with Add step, under the plan.",
      nextOnNew: ["plan-step"],
    },
    {
      title: "Read the prediction",
      at: [
        {
          target: "plan-step",
          body: "Each step gets a badge. Met means the prediction does the step. Likely to fail means it usually does not. Not reached means it ends before the step.",
        },
        RAISE_PANE,
      ],
      otherwise:
        "Each step gets a badge. Met means the prediction does the step. Likely to fail means it usually does not. Not reached means it ends before the step.",
    },
    {
      title: "Δv left",
      at: [
        {
          target: "step-dv",
          body: "The first figure is the Δv this step is expected to use. The second is the Δv left when the step starts.",
        },
        RAISE_PANE,
      ],
      otherwise:
        "A step that uses Δv shows two figures once there is a prediction: the Δv it is expected to use, then the Δv left when the step starts.",
    },
    {
      title: "Timeline",
      at: [
        {
          target: "timeline",
          body: "Drag the Timeline to any moment of the predicted flight, and the widgets show that moment. Exit planning goes back to the live flight.",
        },
      ],
      otherwise:
        "Once there is a prediction, a Timeline shows along the bottom of the screen. Drag it to any moment, and the widgets show that moment.",
    },
  ],
};
