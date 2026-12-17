using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Test double for <see cref="IFlightOpsActuator"/>: records exactly what
    /// each call was made with (so a test can assert typed args reached the
    /// correct actuator method with the correct values) and returns a
    /// per-method, test-configurable result (defaulting to success) instead of
    /// ever touching KSP. Mirrors <see cref="FakeVesselActuator"/>'s
    /// "record + configurable" convention.
    /// </summary>
    internal sealed class FakeFlightOpsActuator : IFlightOpsActuator
    {
        public int RevertToLaunchCallCount;
        public EditorFacilityKind? LastRevertToEditorFacility;
        public int CloseFlightResultsCallCount;
        public int ToTrackingStationCallCount;
        public int ToSpaceCenterCallCount;
        public string? LastSwitchVesselId;
        public int RecoverCallCount;
        public string? LastRecoverVesselId;
        public string? LastLaunchShipName;
        public EditorFacilityKind? LastLaunchFacility;
        public string? LastLaunchSite;
        public IReadOnlyList<string>? LastLaunchCrew;

        public CommandResult RevertToLaunchResult = CommandResult.Ok();
        public CommandResult RevertToEditorResult = CommandResult.Ok();
        public CommandResult ToTrackingStationResult = CommandResult.Ok();
        public CommandResult ToSpaceCenterResult = CommandResult.Ok();
        public CommandResult SwitchVesselResult = CommandResult.Ok();
        public CommandResult RecoverResult = CommandResult.Ok();
        public CommandResult RecoverVesselResult = CommandResult.Ok();
        public CommandResult LaunchResult = CommandResult.Ok();
        public CommandResult LaunchEditorCraftResult = CommandResult.Ok();
        public CommandResult? LaunchRefusalResult;
        public int FollowLaunchCallCount;
        public string? LastLaunchEditorCraftSite;

        public bool LoadScheduled { get; set; }
        public int QuicksaveCallCount;
        public string? LastQuickloadSaveId;
        public string? LastQuickloadRequestedBy;
        public CommandResult<SaveWritten> QuicksaveResult = CommandResult<SaveWritten>.Ok(new SaveWritten { SaveId = "s1", Ut = 10 });
        public CommandResult<LoadScheduled> QuickloadResult = CommandResult<LoadScheduled>.Ok(new LoadScheduled { SaveId = "s1", SaveUt = 10, LoadId = "l1" });

        public CommandResult<SaveWritten> Quicksave()
        {
            QuicksaveCallCount++;
            return QuicksaveResult;
        }

        public CommandResult<LoadScheduled> Quickload(string saveId, string requestedBy)
        {
            LastQuickloadSaveId = saveId;
            LastQuickloadRequestedBy = requestedBy;
            return QuickloadResult;
        }

        public CommandResult RevertToLaunch()
        {
            RevertToLaunchCallCount++;
            return RevertToLaunchResult;
        }

        public CommandResult RevertToEditor(EditorFacilityKind facility)
        {
            LastRevertToEditorFacility = facility;
            return RevertToEditorResult;
        }

        public CommandResult CloseFlightResults()
        {
            CloseFlightResultsCallCount++;
            return CommandResult.Ok();
        }

        public CommandResult ToTrackingStation()
        {
            ToTrackingStationCallCount++;
            return ToTrackingStationResult;
        }

        public CommandResult ToSpaceCenter()
        {
            ToSpaceCenterCallCount++;
            return ToSpaceCenterResult;
        }

        public CommandResult SwitchVessel(string vesselId)
        {
            LastSwitchVesselId = vesselId;
            return SwitchVesselResult;
        }

        public CommandResult Recover()
        {
            RecoverCallCount++;
            return RecoverResult;
        }

        public CommandResult RecoverVessel(string vesselId)
        {
            LastRecoverVesselId = vesselId;
            return RecoverVesselResult;
        }

        public CommandResult? LaunchRefusal() => LaunchRefusalResult;

        public void FollowLaunch() => FollowLaunchCallCount++;

        public CommandResult LaunchEditorCraft(string site)
        {
            LastLaunchEditorCraftSite = site;
            return LaunchEditorCraftResult;
        }

        public CommandResult Launch(string shipName, EditorFacilityKind facility, string site, IReadOnlyList<string> crew)
        {
            LastLaunchShipName = shipName;
            LastLaunchFacility = facility;
            LastLaunchSite = site;
            LastLaunchCrew = crew;
            return LaunchResult;
        }

        public int ReachOfCallCount;
        public string? LastReachVantage;

        /// <summary>Defaults to a centre in the pad's own system.</summary>
        public LaunchReach Reach = new LaunchReach
        {
            CentreName = "Kerbal Space Center",
            SiteName = "Launch Pad",
            CentreSystem = new SystemRoot(1, "Kerbin", isStar: false),
            SiteSystem = new SystemRoot(1, "Kerbin", isStar: false),
        };

        public LaunchReach ReachOf(string vantage, string site)
        {
            ReachOfCallCount++;
            LastReachVantage = vantage;
            return Reach;
        }
    }
}
