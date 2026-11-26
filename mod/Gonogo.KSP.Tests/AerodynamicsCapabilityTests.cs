using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.Tests.CurrencyDelay;
using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// The <c>aerodynamics</c> capability is exclusive: one model answers, the
    /// game's own until an Uplink registers another, and the editor reads the
    /// elected one on every tick with nothing subscribed, through the real
    /// <see cref="ChannelEngine"/>.
    ///
    /// <para>A model holds no state of its own: it is its id. What can starve it
    /// is the capture that asks, if that capture is subscription-gated. The
    /// planted editor declares the capability the way <c>EditorUplink</c> does and
    /// asks from a sampled source; the gated shape is planted too, to show this
    /// drive sees starvation when it is there. <c>EditorUplink</c> itself needs
    /// the game's editor scene, so that its declaration and its capture have the
    /// shape driven here is held from its source text.</para>
    /// </summary>
    public class AerodynamicsCapabilityTests
    {
        // Claimed for the census in Sitrep.Host.IntegrationTests, which fails on an exclusive capability nothing claims.
        //
        // exclusive-capability-starvation: aerodynamics

        private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

        private const string GatedPrefix = "editor.";

        private const string RivalId = "planted-aerodynamics";

        [Fact]
        public void The_games_own_model_answers_while_no_uplink_registers_another()
        {
            var editor = new PlantedEditor(gated: false);

            DriveWithNothingSubscribed(editor);

            Assert.Equal(5, editor.Answers.Count);
            Assert.All(editor.Answers, id => Assert.Equal(AerodynamicsReport.Stock, id));
        }

        [Fact]
        public void A_model_an_uplink_registers_takes_the_capability_and_is_the_only_one_asked()
        {
            var editor = new PlantedEditor(gated: false);
            var rival = new PlantedAerodynamicsUplink();

            DriveWithNothingSubscribed(editor, rival);

            Assert.Equal(5, editor.Answers.Count);
            Assert.All(editor.Answers, id => Assert.Equal(RivalId, id));
            Assert.Equal(0, editor.StockBuilt);
        }

        [Fact]
        public void The_elected_model_is_published_as_it_is_whether_or_not_the_games_drag_applies()
        {
            Assert.Equal(RivalId, AerodynamicsReport.IdFor(RivalId, stockDragApplies: false));
            Assert.Equal(RivalId, AerodynamicsReport.IdFor(RivalId, stockDragApplies: true));
            Assert.Equal(AerodynamicsReport.Unmodelled, AerodynamicsReport.IdFor(AerodynamicsReport.Stock, stockDragApplies: false));
        }

        [Fact]
        public void The_same_ask_behind_a_gated_capture_is_starved_with_nothing_subscribed()
        {
            var editor = new PlantedEditor(gated: true);

            DriveWithNothingSubscribed(editor, new PlantedAerodynamicsUplink());

            Assert.Empty(editor.Answers);
        }

        [Fact]
        public void The_editor_declares_the_capability_exclusive_with_the_games_own_model_as_its_vanilla()
        {
            var declare = CurrencyDelaySourceText.MethodBody(Uplink(), "public void DeclareCapabilities(Kernel kernel)");

            Assert.Contains("Id = AerodynamicsCapability.Id", declare, StringComparison.Ordinal);
            Assert.Contains("Exclusive = true", declare, StringComparison.Ordinal);
            Assert.Contains("Vanilla = _ => new StockAerodynamics()", declare, StringComparison.Ordinal);
        }

        [Fact]
        public void The_editor_asks_the_kernel_from_an_ungated_capture_so_no_subscription_can_starve_it()
        {
            var uplink = Uplink();
            var register = CurrencyDelaySourceText.MethodBody(uplink, "public void Register(IUplinkHost host)");

            Assert.Contains("host.AddSampledSource(CaptureOnMain, HandleOnCourier);", register, StringComparison.Ordinal);
            Assert.Contains("host.Kernel.Query<IAerodynamicsModel>(AerodynamicsCapability.Id).ProviderId", uplink, StringComparison.Ordinal);
        }

        private static string Uplink() => CurrencyDelaySourceText.ReadRelative("EditorUplink.cs");

        /// <summary>The planted Uplinks registered, and five ticks with no client connected.</summary>
        private static void DriveWithNothingSubscribed(params ISitrepUplink[] uplinks)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.RegisterDiscoveredUplinks(uplinks
                .Select(uplink => new UplinkDiscovery.DiscoveredUplink(uplink, ContractVersion.Major, ContractVersion.Minor))
                .ToList());
            engine.ResolveCapabilities();
            engine.Start();
            try
            {
                for (var tick = 1; tick <= 5; tick++)
                {
                    engine.TickAndWait(tick, new KspSnapshot { Ut = tick }, Timeout);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class PlantedEditor : ISitrepUplink, IUplinkCapabilityDeclarer
        {
            private readonly bool _gated;
            private int _stockBuilt;

            public PlantedEditor(bool gated)
            {
                _gated = gated;
            }

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "planted.editor", Name = "planted.editor", Version = "1.0.0" };

            /// <summary>The id the elected model gave on each tick it was asked, in order.</summary>
            public List<string> Answers { get; } = new List<string>();

            /// <summary>How many times the kernel built the vanilla model.</summary>
            public int StockBuilt => _stockBuilt;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void DeclareCapabilities(Kernel kernel)
            {
                kernel.RegisterCapability(new CapabilityDescriptor
                {
                    Id = AerodynamicsCapability.Id,
                    Exclusive = true,
                    SpineCritical = false,
                    Vanilla = _ =>
                    {
                        _stockBuilt++;
                        return new Model(AerodynamicsReport.Stock);
                    },
                });
            }

            public void Register(IUplinkHost host)
            {
                Func<KspSnapshot?, object?> capture = _ =>
                {
                    Answers.Add(host.Kernel.Query<IAerodynamicsModel>(AerodynamicsCapability.Id).ProviderId);
                    return null;
                };
                Action<object?> handle = _ => { };

                if (_gated)
                {
                    host.AddSampledSource(capture, handle, GatedPrefix);
                    return;
                }

                host.AddSampledSource(capture, handle);
            }
        }

        private sealed class PlantedAerodynamicsUplink : ISitrepUplink
        {
            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "planted.aero", Name = "planted.aero", Version = "1.0.0" };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public void Register(IUplinkHost host)
            {
                host.Kernel.RegisterProvider(new ProviderRegistration
                {
                    Capability = AerodynamicsCapability.Id,
                    Id = RivalId,
                    Priority = 10.0,
                    Factory = _ => new Model(RivalId),
                });
            }
        }

        private sealed class Model : IAerodynamicsModel
        {
            public Model(string id)
            {
                ProviderId = id;
            }

            public string ProviderId { get; }
        }
    }
}
