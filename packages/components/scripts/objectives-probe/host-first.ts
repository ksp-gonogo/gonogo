import { installRealTestHost } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  AugmentSlot,
  clearAugments,
  getAugmentsForSlot,
  registerAugment,
} from "@ksp-gonogo/ui-kit";

/* The Making History client registers through `defineUplinkClient`, which needs a host before its module body runs. */
installRealTestHost({
  AugmentSlot,
  clearAugments,
  getAugmentsForSlot,
  registerAugment,
});
