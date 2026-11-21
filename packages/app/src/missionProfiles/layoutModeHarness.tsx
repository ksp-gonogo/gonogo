import { SerialDeviceProvider, SerialDeviceService } from "@ksp-gonogo/serial";
import { render } from "@ksp-gonogo/sitrep-sdk/testing";
import { ModalProvider } from "@ksp-gonogo/ui";
import { MissionProfilesProvider } from "./MissionProfilesContext";
import { MissionProfilesModal } from "./MissionProfilesModal";
import { MissionProfilesService } from "./MissionProfilesService";
import { ProfileDashboard } from "./ProfileDashboard";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    length: 0,
    clear: () => map.clear(),
    key: () => null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => {
      map.delete(k);
    },
  } as Storage;
}

/** The layouts window over one saved layout, "Launch", and the service that holds it. */
export function renderLayoutsWindow(): {
  container: HTMLElement;
  entersMode: () => string | undefined;
} {
  const svc = new MissionProfilesService("main", memoryStorage());
  const launch = svc.save("Launch", [], []);
  const serial = new SerialDeviceService({
    screenKey: "layout-mode-test",
    renderDebounceMs: 0,
  });
  const { container } = render(
    <ModalProvider>
      <SerialDeviceProvider service={serial}>
        <MissionProfilesProvider service={svc}>
          <MissionProfilesModal
            dashboard={
              new ProfileDashboard(svc, () => {}, {
                items: [],
                layout: [],
              })
            }
          />
        </MissionProfilesProvider>
      </SerialDeviceProvider>
    </ModalProvider>,
  );
  return { container, entersMode: () => svc.get(launch.id)?.entersMode };
}
