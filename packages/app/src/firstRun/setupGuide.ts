/*
 * The facts every setup surface repeats: the command that starts Gonogo, the
 * commands that check on it, and the pages a failed check sends the operator
 * to. One module, because the deployed landing, the wizard and the static home
 * page (`docs/homepage/index.html`) all print them and a second spelling of a
 * run command is a second command to keep working. `setupGuide.test.ts` holds
 * the static page and the README to this one.
 */

/** The name the run command gives the container, which every follow-up command addresses. */
export const CONTAINER_NAME = "gonogo";

/**
 * The image tag the run command pulls: the newest release. The README, the
 * home page and the wizard follow by the tests that hold them to this module.
 */
export const RUN_IMAGE_TAG = "latest";

/** What the run command names the KSP computer's IP address as, for the operator to replace. */
export const KSP_HOST_PLACEHOLDER = "<ksp-ip>";

/**
 * Starts the app and the relay in one container, one entry per line it is
 * printed on. Every surface that prints the command renders these lines, so
 * the README, the home page and the app cannot drift.
 */
function runCommandLinesFor(tag: string): string[] {
  return [
    `docker run -d --name ${CONTAINER_NAME} --restart unless-stopped --pull always`,
    `-e KSP_HOST=${KSP_HOST_PLACEHOLDER}`,
    "-p 8080:8080 -p 127.0.0.1:3002:3002",
    "-p 47100:47100/udp -p 47100:47100/tcp",
    `ghcr.io/ksp-gonogo/gonogo:${tag}`,
  ];
}

export const RUN_COMMAND_LINES = runCommandLinesFor(RUN_IMAGE_TAG);

/**
 * The image tag that matches a build of the app: a release candidate's version
 * carries `-rc.` and its image is tagged `rc`, a release is a plain
 * `X.Y.Z` and its image is tagged `latest`. A build that stamps no version
 * (`0.0.0`) takes the tag the static pages print.
 */
export function imageTagOf(version: string): string {
  if (version === "0.0.0") return RUN_IMAGE_TAG;
  return /^\d+\.\d+\.\d+$/.test(version) ? "latest" : "rc";
}

/** The run command as the single line it runs as, with no continuation of any shell's. */
export const RUN_COMMAND = RUN_COMMAND_LINES.join(" ");

/** The shell a command is written for: the default terminal's on Windows, and sh, bash and zsh everywhere else. */
export type CommandShell = "posix" | "powershell";

/**
 * What ends a line that carries on to the next. A backslash continues a line
 * only in sh, bash and zsh; PowerShell takes a backtick. Command Prompt takes
 * neither (its own is `^`), and a browser cannot tell it from PowerShell, so
 * the surfaces that print the PowerShell form say so beside it, in the copy
 * table's `container.powershellNote`.
 */
const LINE_CONTINUATION: Record<CommandShell, string> = {
  posix: "\\",
  powershell: "`",
};

/** The run command broken between flags, each line but the last ending in `shell`'s continuation, so the text pastes and runs as printed. */
export function runCommandFor(
  shell: CommandShell,
  tag: string = RUN_IMAGE_TAG,
): string {
  return runCommandLinesFor(tag).join(` ${LINE_CONTINUATION[shell]}\n  `);
}

/** Fetches the newest image under the run command's tag. `docker run` never pulls a tag it already has, so an update starts here. */
export const UPDATE_PULL_COMMAND = `docker pull ghcr.io/ksp-gonogo/gonogo:${RUN_IMAGE_TAG}`;

/** Removes the running container so the run command can start it again from the newly pulled image. */
export const UPDATE_REMOVE_COMMAND = `docker rm -f ${CONTAINER_NAME}`;

/** Lists the container when it is running, and prints only a header row when it is not. */
export const CONTAINER_STATUS_COMMAND = `docker ps --filter name=${CONTAINER_NAME}`;

/** The container's recent output, which is where a relay that failed to start says why. */
export const CONTAINER_LOGS_COMMAND = `docker logs --tail 50 ${CONTAINER_NAME}`;

/** Where the running app is opened, once the container is up. */
export const LOCAL_APP_URL = "http://localhost:8080";

/** The line the mod writes to `KSP.log` once its server is up, found from the KSP install folder. */
export const MOD_LOG_COMMAND = {
  posix: 'grep "\\[Gonogo\\]" KSP.log',
  windows: 'findstr /C:"[Gonogo]" KSP.log',
} as const;

/** What prints a computer's network address, by the system it runs, since the KSP computer's need not match this browser's. */
export const ADDRESS_COMMAND = {
  windows: "ipconfig",
  macos: "ipconfig getifaddr en0",
  linux: "ip addr show",
} as const;

/** The CKAN identifier every Uplink depends on, and so the one a search for Uplinks names. */
export const CKAN_CORE_IDENTIFIER = "Gonogo";

/** Typed into CKAN's search box, this lists every mod that depends on Gonogo: the Uplinks. */
export const CKAN_UPLINK_FILTER = `dep:${CKAN_CORE_IDENTIFIER}`;

const DOCS = "https://github.com/ksp-gonogo/gonogo/blob/staging/docs";

export const SETUP_LINKS = {
  docker: "https://docs.docker.com/get-started/get-docker/",
  dockerSite: "https://www.docker.com/",
  podmanSite: "https://podman.io/",
  ckanInstall: "https://github.com/KSP-CKAN/CKAN/wiki/Installing-CKAN",
  kspSetup: `${DOCS}/KSP-SETUP.md`,
  networking: `${DOCS}/NETWORKING.md`,
  reporting: `${DOCS}/REPORTING.md`,
  relayPorts: `${DOCS}/NETWORKING.md#friends-on-other-networks`,
  source: "https://github.com/ksp-gonogo/gonogo",
  upgrading:
    "https://github.com/ksp-gonogo/gonogo#upgrading-from-an-earlier-version",
  troubleshooting:
    "https://github.com/ksp-gonogo/gonogo#if-something-is-not-working",
  uplinkDocs: "https://ksp-gonogo.github.io/uplink-dev-docs/",
  apiDocs: "https://ksp-gonogo.github.io/uplink-dev-docs/reference/client/",
} as const;

/** Gonogo's SpaceDock page for the mod id the build was given, or null when it was given none, which is the case until the listing exists. */
export function spacedockPage(modId: string | undefined): string | null {
  return modId && /^\d+$/.test(modId)
    ? `https://spacedock.info/mod/${modId}`
    : null;
}

/** True on a Windows browser, where the log check is `findstr` rather than `grep` and a command is written for PowerShell. */
export function isWindows(): boolean {
  return /Windows/.test(globalThis.navigator?.userAgent ?? "");
}

/**
 * The system this browser runs on, matching a key of `ADDRESS_COMMAND`, or
 * null when the browser does not say (a phone, a tablet, an unfamiliar
 * system). A Steam Deck reads as Linux.
 */
export function browserSystem(): keyof typeof ADDRESS_COMMAND | null {
  const agent = globalThis.navigator?.userAgent ?? "";
  if (/Android|iPhone|iPad|iPod/.test(agent)) return null;
  if (/Windows/.test(agent)) return "windows";
  if (/Macintosh|Mac OS X/.test(agent)) return "macos";
  if (/Linux|X11/.test(agent)) return "linux";
  return null;
}

/** The shell this browser's operating system opens by default. */
export function browserShell(): CommandShell {
  return isWindows() ? "powershell" : "posix";
}
