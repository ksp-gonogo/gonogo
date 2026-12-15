import { registerAugment, registerUplinkTopic } from "@ksp-gonogo/sitrep-sdk";
import {
  Badge,
  Button,
  Card,
  Cluster,
  Grid,
  SectionTitle,
  Select,
  Stack,
  SubjectHeading,
  Text,
} from "@ksp-gonogo/ui-kit";
import { PLANTED_UPLINK } from "./plantedUplink";

/**
 * Stand-ins for the sections an Uplink composes into a widget body, built from
 * the shapes that do not fit a narrow tile on their own: a card nested in a
 * section, a long single word, a select and a long button in CommNet, and a row
 * of fixed columns in Ground Track.
 *
 * Requires its own Domain, so they render only in the narrow tile scenes.
 */
const DOMAIN = "planted-narrow-tile";

registerUplinkTopic(`${DOMAIN}.available`);

const LABEL_STYLE = {
  letterSpacing: "0.1em",
  textTransform: "uppercase",
} as const;

function NarrowCommSections() {
  return (
    <Stack gap="related">
      <Stack gap="caption">
        <Text size="xs" level="muted" style={LABEL_STYLE}>
          Link budget
        </Text>
        <Grid
          cols="auto 1fr"
          gap="label-value"
          rowGap="readout-row"
          align="baseline"
        >
          <Text size="xs" level="muted" style={LABEL_STYLE}>
            Margin
          </Text>
          <Text size="sm" data-narrow-margin="">
            85.4 dB
          </Text>
        </Grid>
      </Stack>
      <Badge tone="warn">High radiation environment</Badge>
      <Card>
        <Stack gap="related-dense">
          <SectionTitle>Antenna targeting</SectionTitle>
          <SubjectHeading>
            <Text size="sm">Communotron 16</Text>
          </SubjectHeading>
          <Select aria-label="Target mode" defaultValue="body">
            <option value="body">Azimuth / elevation</option>
          </Select>
          <Cluster wrap justify="start">
            <Button variant="ghost" size="sm">
              ADD TARGET ABOVE
            </Button>
          </Cluster>
        </Stack>
      </Card>
    </Stack>
  );
}

const FIXED_ROW = {
  display: "grid",
  gridTemplateColumns: "48px 1fr 40px 32px",
  gap: "6px",
} as const;

function FixedColumnsSection() {
  return (
    <div style={FIXED_ROW}>
      <span>Alt Hi</span>
      <span />
      <span>46%</span>
      <span />
    </div>
  );
}

registerAugment({
  id: "planted-narrow-tile:comm-signal",
  augments: "comm-signal.sections",
  requires: DOMAIN,
  owner: PLANTED_UPLINK,
  component: NarrowCommSections,
});

registerAugment({
  id: "planted-narrow-tile:ground-track",
  augments: "ground-track.sections",
  requires: DOMAIN,
  owner: PLANTED_UPLINK,
  component: FixedColumnsSection,
});
