using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Host;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>editor.*</c> uplink: publishes the craft open in the Vehicle Assembly
    /// Building or the Spaceplane Hangar as <c>editor.craft</c>,
    /// <c>editor.parts</c> and <c>editor.physics</c>, with the launch site it is
    /// bound for as <c>editor.launch</c>, and withdraws all four when the editor is left.
    ///
    /// <para>The craft is read on the main thread after an edit and not every
    /// frame (<see cref="EditorSampler"/>), then mapped and published on the
    /// Courier thread. Every channel is <see cref="ChannelDeclaration.HeldAtHome"/>:
    /// the editor is a screen of the game at the home command and the craft on its
    /// floor is that command's own record, like the saved craft it is built from, so
    /// each command centre reads it after its own delay home.</para>
    /// </summary>
    [SitrepUplink("editor")]
    public sealed class EditorUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        private HeldPublisher? _craft;
        private HeldPublisher? _parts;
        private HeldPublisher? _physics;
        private HeldPublisher? _launch;
        private bool _hooked;
        private EditorSampler? _sampler;
        private IUplinkHost? _host;

        private static ChannelDeclaration Channel(string topic) => new ChannelDeclaration
        {
            Kind = SampleKind.Discrete,
            Requires = Requirement.None,
            Topic = topic,
            Delivery = Delivery.LossyLatest,
            Delay = DelayRole.Delayed,
            HeldAtHome = true,
            Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
        };

        public UplinkManifest Manifest { get; } = new UplinkManifest
        {
            Id = "editor",
            Bundled = true,
            Version = "1.0.0",
            Channels = new List<ChannelDeclaration>
            {
                Channel(EditorViewProvider.CraftTopic),
                Channel(EditorViewProvider.PartsTopic),
                Channel(EditorPhysicsViewProvider.PhysicsTopic),
                Channel(EditorPhysicsViewProvider.LaunchTopic),
            },
        };

        public UplinkHealth Health() => UplinkHealth.Healthy;

        /// <summary>The game's own aerodynamics.</summary>
        private sealed class StockAerodynamics : IAerodynamicsModel
        {
            public string ProviderId => "stock";
        }

        /// <summary>
        /// Declares the exclusive <c>aerodynamics</c> capability with the game's own
        /// model as its vanilla provider, so a mod that replaces the aerodynamics
        /// can take it from its own Uplink. Not spine-critical: with no provider
        /// resolved the editor publishes the stock id.
        /// </summary>
        public void DeclareCapabilities(Kernel kernel)
        {
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = AerodynamicsCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => new StockAerodynamics(),
            });
        }

        public void Register(IUplinkHost host)
        {
            _craft = new HeldPublisher(host.Publisher(EditorViewProvider.CraftTopic));
            _parts = new HeldPublisher(host.Publisher(EditorViewProvider.PartsTopic));
            _physics = new HeldPublisher(host.Publisher(EditorPhysicsViewProvider.PhysicsTopic));
            _launch = new HeldPublisher(host.Publisher(EditorPhysicsViewProvider.LaunchTopic));
            _host = host;
            _sampler = new EditorSampler(new EditorFloor(() => AerodynamicsId(host), () => Sitrep.Host.ActionGroups.ActionGroupsElection.Elected(host.Kernel)), message => GonogoLog.Warn("editor", message));
            (host as IFirstSubscriberHost)?.OnFirstSubscriber(topic => _sampler?.Subscribed(topic));
            host.AddSampledSource(CaptureOnMain, HandleOnCourier);
            HookGameEvents();
        }

        /// <summary>
        /// The id of the aerodynamics the game flies craft with: the elected provider's, or
        /// <c>"stock"</c>, or <c>"unmodelled"</c> where the game's own drag is switched off and
        /// no provider stands in for it.
        /// </summary>
        internal static string AerodynamicsId(IUplinkHost host)
        {
            string elected;
            try
            {
                elected = host.Kernel.Query<IAerodynamicsModel>(AerodynamicsCapability.Id).ProviderId;
            }
            catch (InvalidOperationException)
            {
                elected = AerodynamicsReport.Stock;
            }

            return AerodynamicsReport.IdFor(elected, StockDragApplies());
        }

        /// <summary>
        /// Whether the game's own drag acts on a craft: its drag switch is on and the multiplier it
        /// scales drag-cube drag by is above zero. A mod that replaces the game's aerodynamics
        /// zeroes the multiplier, whichever mod it is.
        /// </summary>
        internal static bool StockDragApplies() => PhysicsGlobals.ApplyDrag && PhysicsGlobals.DragCubeMultiplier > 0f;

        /// <summary>MAIN-THREAD: the craft on the editor floor when an edit is due, the withdrawal when the editor was left, or otherwise the instant at which what was last published still stands.</summary>
        internal object? CaptureOnMain(KspSnapshot? snapshot)
        {
            var ut = snapshot?.Ut ?? Planetarium.GetUniversalTime();
            return (object?)_sampler?.Capture(ut, topic => _host?.IsAnyTopicSubscribed(topic) ?? false) ?? new Unchanged { Ut = ut };
        }

        private sealed class Unchanged
        {
            public double Ut;
        }

        /// <summary>COURIER-THREAD: map and publish a captured craft, or publish nothing for the withdrawal.</summary>
        internal void HandleOnCourier(object? captured)
        {
            if (captured is Unchanged unchanged)
            {
                _parts?.Repeat(unchanged.Ut);
                _craft?.Repeat(unchanged.Ut);
                _physics?.Repeat(unchanged.Ut);
                _launch?.Repeat(unchanged.Ut);
                return;
            }

            if (captured is not EditorSample sample)
            {
                return;
            }

            if (sample.Wants(EditorViewProvider.PartsTopic) && (!sample.Open || sample.Craft != null))
            {
                _parts?.Publish(EditorViewProvider.BuildPartsWire(sample.Parts), sample.Ut);
            }

            if (sample.Wants(EditorViewProvider.CraftTopic) && (!sample.Open || sample.Craft != null))
            {
                _craft?.Publish(EditorViewProvider.BuildCraftWire(sample.Craft, sample.Parts), sample.Ut);
            }

            if (sample.Wants(EditorPhysicsViewProvider.PhysicsTopic) && (!sample.Open || sample.Craft != null))
            {
                _physics?.Publish(EditorPhysicsViewProvider.BuildPhysicsWire(sample.Physics), sample.Ut);
            }

            if (sample.Wants(EditorPhysicsViewProvider.LaunchTopic) && (!sample.Open || sample.Launch != null))
            {
                _launch?.Publish(EditorPhysicsViewProvider.BuildLaunchWire(sample.Launch), sample.Ut);
            }
        }

        /* Instance methods on purpose: EventData.Add reads the handler's Target, which is null for a static method and throws. */
        private void HookGameEvents()
        {
            if (_hooked)
            {
                return;
            }

            _hooked = true;
            GameEvents.onEditorShipModified.Add(OnShipModified);
            /* Moving a kerbal into or out of a seat changes the craft's mass and raises no modified event. */
            GameEvents.onEditorShipCrewModified.Add(OnCrewModified);
            GameEvents.onEditorRestart.Add(OnRestart);
            /* The game's modified event comes with its backup, which a part dropped by some routes reaches before the craft has the part, so the part's own event says the craft changed once it has. */
            GameEvents.onEditorPartEvent.Add(OnPartEvent);
            /* An undo or a redo rebuilds the craft and gives every part a new persistent id. */
            GameEvents.onEditorUndo.Add(OnUndo);
            GameEvents.onEditorRedo.Add(OnRedo);
            GameEvents.StageManager.OnGUIStageSequenceModified.Add(OnStageSequenceModified);
            /* The game works out ΔV over several frames after an edit and its ready flag stays up meanwhile, so this event is what says the figures are the edited craft's. */
            GameEvents.onDeltaVCalcsCompleted.Add(OnDeltaVCalculated);
        }

        private void OnShipModified(ShipConstruct ship) => _sampler?.EditEvent("onEditorShipModified");

        private void OnUndo(ShipConstruct ship) => _sampler?.EditEvent("onEditorUndo");

        private void OnRedo(ShipConstruct ship) => _sampler?.EditEvent("onEditorRedo");

        private void OnCrewModified(VesselCrewManifest manifest) => _sampler?.EditEvent("onEditorShipCrewModified");

        private void OnRestart() => _sampler?.EditEvent("onEditorRestart");

        private void OnDeltaVCalculated() => _sampler?.DeltaVCalculated();

        private void OnStageSequenceModified() => _sampler?.EditEvent("OnGUIStageSequenceModified");

        private void OnPartEvent(ConstructionEventType type, Part part)
        {
            if (type == ConstructionEventType.PartAttached || type == ConstructionEventType.PartDetached || type == ConstructionEventType.PartDeleted)
            {
                _sampler?.EditEvent("onEditorPartEvent " + type);
            }
        }
    }
}
