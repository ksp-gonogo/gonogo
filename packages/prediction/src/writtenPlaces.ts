/**
 * A provider's places of the bodies, held to be compared with another answer:
 * a digest that equal places share, and what tells two answers of one digest
 * apart.
 */
export interface WrittenPlaces {
  digest: string;
  /** The body names and how many places each has, in the answer's order. */
  names: string;
  /** Every place as its numbers, in the answer's order. Absent for an answer of another shape, which `text` holds whole. */
  numbers?: Float64Array;
  text?: string;
}

const written = new WeakMap<object, WrittenPlaces>();

/* The numbers a place is written as: its time, three each of where it is and how it moves, whether it says how the body is turned, and the four of the turn. */
const NUMBERS_OF_A_PLACE = 12;
/* How a place says the body is turned: not at all, that the provider gave no turn, or the turn. */
const NO_TURN_SAID = 0;
const NO_TURN_GIVEN = 1;
const TURNED = 2;

/**
 * `places` written to be compared, once for each answer however often it is
 * asked for. The places are megabytes as text, so their numbers are read
 * straight into an array, which takes a fraction of the time writing the text
 * does on the page's own thread.
 */
export function writtenPlaces(places: object): WrittenPlaces {
  const had = written.get(places);
  if (had) return had;
  const made = asNumbers(places) ?? asText(places);
  written.set(places, made);
  return made;
}

/** True when the two were written from places with the same bodies, in the same order, at the same numbers. */
export function samePlacesWritten(a: WrittenPlaces, b: WrittenPlaces): boolean {
  if (a === b) return true;
  if (a.names !== b.names || a.text !== b.text) return false;
  const x = a.numbers;
  const y = b.numbers;
  if (!x || !y) return x === y;
  if (x.length !== y.length) return false;
  /* By their bits, so two places that are both not a number are the same place. */
  const p = new Uint32Array(x.buffer);
  const q = new Uint32Array(y.buffer);
  for (let i = 0; i < p.length; i += 1) if (p[i] !== q[i]) return false;
  return true;
}

/**
 * Places as a message to a worker carries them: their numbers where they were
 * written as numbers, which a message copies in one piece, and the places
 * themselves otherwise.
 */
export type SentPlaces =
  | { names: string; numbers: Float64Array }
  | { whole: object };

/** `places` as a message to a worker carries them. The worker reads them back with {@link placesSent}. */
export function placesToSend(places: object): SentPlaces {
  const { names, numbers } = writtenPlaces(places);
  return numbers ? { names, numbers } : { whole: places };
}

/** The places {@link placesToSend} was given, read back from what it sent: every body under its name, every place with the numbers it had. */
export function placesSent<T extends object>(sent: SentPlaces): T {
  if ("whole" in sent) return sent.whole as T;
  const { numbers } = sent;
  const lists: [string, number][] = JSON.parse(sent.names);
  let at = 0;
  return Object.fromEntries(
    lists.map(([name, length]) => {
      const list = new Array<unknown>(length);
      for (let i = 0; i < length; i += 1) {
        const ut = numbers[at];
        const pos = [numbers[at + 1], numbers[at + 2], numbers[at + 3]];
        const vel = [numbers[at + 4], numbers[at + 5], numbers[at + 6]];
        const turn = numbers[at + 7];
        list[i] =
          turn === NO_TURN_SAID
            ? { ut, pos, vel }
            : {
                ut,
                pos,
                vel,
                orientation:
                  turn === TURNED
                    ? [
                        numbers[at + 8],
                        numbers[at + 9],
                        numbers[at + 10],
                        numbers[at + 11],
                      ]
                    : null,
              };
        at += NUMBERS_OF_A_PLACE;
      }
      return [name, list];
    }),
  ) as T;
}

const isNumbers = (v: unknown, length: number): v is readonly number[] => {
  if (!Array.isArray(v) || v.length !== length) return false;
  for (let i = 0; i < length; i += 1)
    if (typeof v[i] !== "number") return false;
  return true;
};

/* The places as their numbers, or nothing where any of them holds anything but a time, a position, a velocity and a turn. */
function asNumbers(places: object): WrittenPlaces | undefined {
  const lists: (readonly [string, readonly unknown[]])[] = [];
  let count = 0;
  for (const [name, list] of Object.entries(places)) {
    if (!Array.isArray(list)) return undefined;
    lists.push([name, list]);
    count += list.length;
  }
  const numbers = new Float64Array(count * NUMBERS_OF_A_PLACE);
  let at = 0;
  for (const [, list] of lists) {
    for (const place of list) {
      if (typeof place !== "object" || place === null) return undefined;
      const { ut, pos, vel, orientation } = place as Record<string, unknown>;
      if (typeof ut !== "number" || !isNumbers(pos, 3) || !isNumbers(vel, 3))
        return undefined;
      const q = isNumbers(orientation, 4) ? orientation : undefined;
      const turn =
        orientation === undefined
          ? "orientation" in place
            ? undefined
            : NO_TURN_SAID
          : orientation === null
            ? NO_TURN_GIVEN
            : q
              ? TURNED
              : undefined;
      if (
        turn === undefined ||
        Object.keys(place).length !== (turn === NO_TURN_SAID ? 3 : 4)
      )
        return undefined;
      numbers[at] = ut;
      numbers[at + 1] = pos[0];
      numbers[at + 2] = pos[1];
      numbers[at + 3] = pos[2];
      numbers[at + 4] = vel[0];
      numbers[at + 5] = vel[1];
      numbers[at + 6] = vel[2];
      numbers[at + 7] = turn;
      if (q) {
        numbers[at + 8] = q[0];
        numbers[at + 9] = q[1];
        numbers[at + 10] = q[2];
        numbers[at + 11] = q[3];
      }
      at += NUMBERS_OF_A_PLACE;
    }
  }
  const names = JSON.stringify(
    lists.map(([name, list]) => [name, list.length]),
  );
  const words = new Uint32Array(numbers.buffer);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < names.length; i += 1) {
    const code = names.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b) ^ (b >>> 13);
  }
  for (let i = 0; i < words.length; i += 1) {
    a = Math.imul(a ^ words[i], 0x01000193);
    b = Math.imul(b ^ words[i], 0x85ebca6b) ^ (b >>> 13);
  }
  return {
    names,
    numbers,
    digest: `places:${numbers.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`,
  };
}

function asText(places: object): WrittenPlaces {
  const text = JSON.stringify(places);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b) ^ (b >>> 13);
  }
  return {
    names: "",
    text,
    digest: `places-text:${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`,
  };
}
