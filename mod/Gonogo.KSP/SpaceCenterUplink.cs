using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.Crew;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>spaceCenter.*</c> uplink: declares the launch-site / scene /
    /// crew-roster / saved-ships / parts-available / points-of-interest
    /// channels (<c>spaceCenter.launchSites</c>, <c>spaceCenter.scene</c>,
    /// <c>spaceCenter.crewRoster</c>, <c>spaceCenter.savedShips</c>,
    /// <c>spaceCenter.partsAvailable</c>, <c>spaceCenter.pois</c>) and wires
    /// <see cref="SpaceCenterViewProvider"/>'s builders as their channel
    /// sources. A new file rather than an addition to <see cref="SystemUplink"/>,
    /// so it doesn't thrash any existing uplink's ChannelDeclaration list.
    ///
    /// No <see cref="ISnapshotSampler"/> is registered: <c>KspHost.Sample</c>
    /// already populates the raw <c>"scene"</c> and <c>"spaceCenter"</c> snapshot
    /// keys (see its own doc comments), so the providers have their data,
    /// <see cref="IUplinkHost.AddSampler"/> is for a future uplink whose data
    /// isn't already on the snapshot.
    ///
    /// <para>Every channel but the scene is
    /// <see cref="ChannelDeclaration.HeldAtHome"/>: the launch sites and their pads,
    /// the crew roster and the Astronaut Complex's applicants, the saved craft, the
    /// buildable part count and the map's contract waypoints are the space centre's
    /// own records, so each vantage learns a change after its delay to home. The
    /// current scene is <see cref="DelayRole.TrueNow"/>, being which screen the game
    /// is showing rather than anything the space centre holds. Each hands back a
    /// fresh list/dict every call, so ChannelEmitter's change-gate reads every
    /// considered sample as "changed"; a 30s keyframe floor covers the steady state
    /// (these rarely change tick-to-tick).</para>
    /// </summary>
    [SitrepUplink("spaceCenter")]
    public sealed class SpaceCenterUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "spaceCenter",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.LaunchSitesTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.SceneTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.TrueNow,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.CrewRosterTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.SavedShipsTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.PartsAvailableTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.PoisTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
                new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Requires = Requirement.None,
                    Topic = SpaceCenterViewProvider.AstronautComplexTopic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    HeldAtHome = true,
                },
            },
        };

        /// <summary>Mandatory health self-report (see <see cref="ISitrepUplink.Health"/>): a plain
        /// channel uplink is Healthy once it has registered without error.</summary>
        public UplinkHealth Health() => UplinkHealth.Healthy;

        /// <summary>
        /// Declares the exclusive <c>"crewStanding"</c> capability: what this
        /// install makes of a kerbal whose roster status alone is not the answer.
        ///
        /// <para>Declared here, in the pre-Register capability pass: a provider
        /// uplink's <c>RegisterProvider</c> throws if the capability does not
        /// exist yet, and assembly-scan discovery fixes no order between
        /// uplinks.</para>
        ///
        /// <para>Owned by this uplink because it owns
        /// <c>spaceCenter.crewRoster</c>, whose entries carry the elected
        /// backend's answer. That is the shared-namespace-single-declaration
        /// rule: a provider adds an interpretation, never a channel of its
        /// own.</para>
        /// </summary>
        public void DeclareCapabilities(Kernel kernel)
        {
            CrewStandingElection.RegisterCapability(kernel);

            // Vehicles a mod keeps on a site before they are vessels of the game.
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = LaunchSiteVehiclesCapability.Id,
                Exclusive = false,
                SpineCritical = false,
            });

            // A mod that launches only the vehicles it has built says which, per site.
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = LaunchSiteLimitCapability.Id,
                Exclusive = false,
                SpineCritical = false,
            });

            // The save's craft folders, offered to any Uplink. Core is the only
            // provider and there is no election to hold: a craft folder is a fact
            // about the save's directory rather than a model a mod could have a
            // rival opinion about. It is a capability all the same because that is
            // the only route an Uplink has into core.
            //
            // Declared beside the crew standing above for the same two-pass
            // reason, and NOT SpineCritical: an install without it publishes no
            // craft listing, and the commands that would use one draw dark with
            // their reason rather than the stream failing.
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = CraftCatalogueCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new CraftCatalogueBackend(),
            });

            // The ledger the crew roster goes through, offered to any Uplink whose own
            // lists a far craft can change.
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = HomeNewsCapability.CapabilityId,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new HomeNewsBackend(),
            });
        }

        public void Register(IUplinkHost host)
        {
            host.AddChannelSource(SpaceCenterViewProvider.LaunchSitesTopic, SpaceCenterViewProvider.BuildLaunchSites);
            host.AddChannelSource(SpaceCenterViewProvider.SceneTopic, SpaceCenterViewProvider.BuildScene);
            host.AddChannelSource(SpaceCenterViewProvider.CrewRosterTopic, SpaceCenterViewProvider.BuildCrewRoster);
            host.AddChannelSource(SpaceCenterViewProvider.SavedShipsTopic, SpaceCenterViewProvider.BuildSavedShips);
            host.AddChannelSource(SpaceCenterViewProvider.PartsAvailableTopic, SpaceCenterViewProvider.BuildPartsAvailable);
            host.AddChannelSource(SpaceCenterViewProvider.PoisTopic, SpaceCenterViewProvider.BuildPois);
            host.AddChannelSource(SpaceCenterViewProvider.AstronautComplexTopic, SpaceCenterViewProvider.BuildAstronautComplex);
        }
    }
}
