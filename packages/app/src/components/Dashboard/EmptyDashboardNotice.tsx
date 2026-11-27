import { useGameContext, useScreen } from "@ksp-gonogo/core";
import { Button, EmptyState, Stack, Switch } from "@ksp-gonogo/ui-kit";
import styled from "styled-components";
import { useAnalyticsConsent } from "../../analytics/useAnalyticsConsent";
import { DEFAULT_TEMPLATES } from "../../missionProfiles/layoutTemplates";
import { BINDABLE_SCENES } from "../../missionProfiles/MissionProfilesService";
import { useProfileDashboardController } from "../../missionProfiles/ProfileDashboardContext";
import { useOpenComponentPicker } from "../ComponentOverlay";

/**
 * What a dashboard with no widgets shows, with a button that opens the same
 * picker as the Add widget button in the corner. Outside a screen that
 * mounts the picker there is nothing for it to open, so it shows no button.
 * On a screen that keeps layouts it also offers "Add default layouts": one
 * layout for flight, one for planning in the editor and one for the space
 * centre and tracking station, switching automatically when the game changes
 * scene.
 * On a screen that owns its analytics setting it also offers a quiet switch for
 * sending anonymous analytics, off until the operator turns it on; it is the
 * same setting as Settings, General.
 */
export function EmptyDashboardNotice() {
  const openPicker = useOpenComponentPicker();
  const screen = useScreen();
  const layouts = useProfileDashboardController();
  const { scene } = useGameContext();
  const [analytics, setAnalytics] = useAnalyticsConsent();
  return (
    <EmptyDashboardNotice__Frame>
      <EmptyState layout="fill">
        <Stack>
          <span>No widgets on this dashboard</span>
          {openPicker && (
            <Button variant="primary" type="button" onClick={openPicker}>
              Add a widget
            </Button>
          )}
          {layouts && (
            <Button
              type="button"
              onClick={() =>
                layouts.addTemplates(
                  DEFAULT_TEMPLATES,
                  BINDABLE_SCENES.find((s) => s === scene),
                )
              }
            >
              Add default layouts
            </Button>
          )}
          {screen !== "station" && (
            <Switch
              checked={analytics}
              onChange={setAnalytics}
              label="Send anonymous logs and errors"
            />
          )}
        </Stack>
      </EmptyState>
    </EmptyDashboardNotice__Frame>
  );
}

const EmptyDashboardNotice__Frame = styled.div`
  display: flex;
  height: 60vh;
`;
