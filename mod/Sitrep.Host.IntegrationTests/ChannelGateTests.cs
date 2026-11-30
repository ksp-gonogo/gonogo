using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core;
using Sitrep.Host;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A channel that declares what the save must have unlocked is sampled
    /// beside the gated commands and published in the channel half of
    /// <c>system.uplink.gates</c>, with the refusal naming the missing unlock,
    /// so a client can say "Missing tech: Flight Control" instead of drawing
    /// an empty value.
    /// </summary>
    public class ChannelGateTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        [Fact]
        public async Task ALockedChannelIsPublishedWithTheUnlockItIsMissing()
        {
            var channels = await SampleChannels(new ChannelGateProbeUplink());

            var entry = Assert.Single(channels, c => (string?)c["topic"] == ChannelGateProbeUplink.LockedTopic);
            var verdict = Assert.IsType<Dictionary<string, object?>>(entry["verdict"]);
            Assert.Equal((double)(int)GateOutcome.Fail, verdict["outcome"]);
            Assert.Equal("notUnlocked", verdict["errorCode"]);

            var missing = Assert.Single(Assert.IsType<List<object?>>(verdict["missing"]).Cast<Dictionary<string, object?>>());
            Assert.Equal((double)(int)UnlockKind.Tech, missing["kind"]);
            Assert.Equal("flightControl", missing["id"]);
            Assert.Equal("Flight Control", missing["name"]);
            Assert.Equal(45.0, missing["scienceCost"]);
            Assert.False(missing.ContainsKey("tier"));
        }

        /// <summary>
        /// A requirement's statement rides the refusal of the channel that
        /// declared it, and no other channel asking the same question carries it.
        /// </summary>
        [Fact]
        public async Task ARefusalCarriesTheStatementOfTheRequirementThatRefused()
        {
            var channels = await SampleChannels(new ChannelGateProbeUplink());

            Dictionary<string, object?> Verdict(string topic) => Assert.IsType<Dictionary<string, object?>>(
                Assert.Single(channels, c => (string?)c["topic"] == topic)["verdict"]);

            var stated = Verdict(ChannelGateProbeUplink.StatedTopic);
            Assert.Equal(ChannelGateProbeUplink.Statement, stated["statement"]);
            Assert.Equal("notUnlocked", stated["errorCode"]);
            Assert.True(stated.ContainsKey("missing"));
            Assert.False(Verdict(ChannelGateProbeUplink.LockedTopic).ContainsKey("statement"));
        }

        /// <summary>
        /// A channel stating <see cref="Requirement.None"/>, and one an older
        /// Uplink declared with no Requires at all, have nothing to publish:
        /// absence from the channel half is what "nothing gates this" looks like.
        /// </summary>
        [Fact]
        public async Task AnUngatedChannelHasNoEntry()
        {
            var channels = await SampleChannels(new ChannelGateProbeUplink());

            Assert.DoesNotContain(channels, c => (string?)c["topic"] == ChannelGateProbeUplink.UngatedTopic);
            Assert.DoesNotContain(channels, c => (string?)c["topic"] == ChannelGateProbeUplink.UnstatedTopic);
        }

        /// <summary>
        /// A dynamic namespace whose requirement reads its sub-topic is judged
        /// per subscribed topic, so one namespace can lock some of its topics
        /// (one scan type) and leave the rest open. A topic nobody subscribed
        /// has no entry.
        /// </summary>
        [Fact]
        public async Task ADynamicNamespaceIsJudgedPerSubscribedTopicWhenItsRequirementReadsTheSubTopic()
        {
            var locked = ChannelGateProbeUplink.KeyedPrefix + "Kerbin.locked";
            var open = ChannelGateProbeUplink.KeyedPrefix + "Kerbin.open";

            var channels = await SampleChannels(new ChannelGateProbeUplink(), locked, open);

            var lockedVerdict = Assert.IsType<Dictionary<string, object?>>(
                Assert.Single(channels, c => (string?)c["topic"] == locked)["verdict"]);
            Assert.Equal("notUnlocked", lockedVerdict["errorCode"]);
            var openVerdict = Assert.IsType<Dictionary<string, object?>>(
                Assert.Single(channels, c => (string?)c["topic"] == open)["verdict"]);
            Assert.Equal((double)(int)GateOutcome.Pass, openVerdict["outcome"]);
            Assert.DoesNotContain(channels, c => (string?)c["topic"] == ChannelGateProbeUplink.KeyedPrefix + "Mun.locked");
        }

        /// <summary>
        /// A gate evaluator is an uplink's own code and may declare a channel
        /// while the sample is still walking the declarations. The walk takes
        /// its inputs whole first, so that is not a fault and the verdicts are
        /// still published.
        /// </summary>
        [Fact]
        public async Task AGateThatDeclaresAChannelWhileBeingEvaluatedDoesNotBreakTheSample()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            var declared = false;
            var uplink = new ChannelGateProbeUplink
            {
                OnTechGate = () =>
                {
                    if (declared) return;
                    declared = true;
                    engine.EnsureDynamicTopicDeclared(
                        ChannelGateProbeUplink.KeyedPrefix,
                        ChannelGateProbeUplink.KeyedPrefix + "Kerbin.late");
                },
            };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, ChannelEngine.UplinkGatesTopic, Timeout);

                engine.SampleCommandGates();
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

                var delivered = await ReceiveStreamDataAsync(client, Timeout);
                var payload = Assert.IsType<Dictionary<string, object?>>(delivered.Payload);
                var channels = Assert.IsType<List<object?>>(payload["channels"]).Cast<Dictionary<string, object?>>().ToList();
                Assert.True(declared);
                Assert.Contains(channels, c => (string?)c["topic"] == ChannelGateProbeUplink.LockedTopic);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AChannelRequirementThatNeedsArgumentsRefusesItsUplinkAlone()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            var uplink = new ChannelGateProbeUplink { NeedsAnArgument = true };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var refused = engine.AvailabilityOf(uplink.Manifest.Id);
                Assert.False(refused.IsAvailable);
                Assert.Contains("which a channel never has", refused.Reason);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public void AStaticChannelMayNotReadASubTopic()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            var uplink = new ChannelGateProbeUplink { NeedsAnArgument = true, Argument = ChannelArguments.SubTopic };
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                var refused = engine.AvailabilityOf(uplink.Manifest.Id);
                Assert.False(refused.IsAvailable);
                Assert.Contains("which a channel never has", refused.Reason);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static async Task<List<Dictionary<string, object?>>> SampleChannels(
            ChannelGateProbeUplink uplink,
            params string[] alsoSubscribe)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", executeCommandsOnMainThread: true);
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                foreach (var topic in alsoSubscribe)
                {
                    await SubscribeAsync(client, topic, Timeout);
                }
                await SubscribeAsync(client, ChannelEngine.UplinkGatesTopic, Timeout);

                engine.SampleCommandGates();
                engine.TickAndWait(1.0, new KspSnapshot { Ut = 1.0 }, Timeout);

                var delivered = await ReceiveStreamDataAsync(client, Timeout);
                var payload = Assert.IsType<Dictionary<string, object?>>(delivered.Payload);
                return Assert.IsType<List<object?>>(payload["channels"]).Cast<Dictionary<string, object?>>().ToList();
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class ChannelGateProbeUplink : ISitrepUplink
        {
            public const string LockedTopic = "probe.locked";
            public const string UngatedTopic = "probe.ungated";
            public const string StatedTopic = "probe.stated";
            public const string Statement = "Needs probe research";
            public const string UnstatedTopic = "probe.unstated";
            public const string TechKind = "probe-tech";
            public const string KeyedPrefix = "probe.keyed.";
            public const string SubTopicKind = "probe-subtopic";

            public bool NeedsAnArgument { get; set; }

            public Action? OnTechGate { get; set; }

            public string Argument { get; set; } = "partId";

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest => new UplinkManifest
            {
                Id = "channel-gate-probe",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Declare(LockedTopic, new[]
                    {
                        new CommandRequirement
                        {
                            Kind = TechKind,
                            Needs = NeedsAnArgument ? new[] { Argument } : new string[0],
                        },
                    }),
                    Declare(StatedTopic, new[] { new CommandRequirement { Kind = TechKind, Statement = Statement } }),
                    Declare(UngatedTopic, Requirement.None),
                    Declare(UnstatedTopic, null),
                },
            };

            private static ChannelDeclaration Declare(string topic, CommandRequirement[]? requires) => new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Delay = DelayRole.TrueNow,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                Requires = requires,
            };

            public void Register(IUplinkHost host)
            {
                host.AddGateEvaluator(new TechGate(() => OnTechGate?.Invoke()));
                host.AddChannelSource(LockedTopic, _ => null);
                host.AddChannelSource(StatedTopic, _ => null);
                host.AddChannelSource(UngatedTopic, _ => null);
                host.AddChannelSource(UnstatedTopic, _ => null);
                host.AddGateEvaluator(new SubTopicGate());
                host.RegisterDynamicNamespace(KeyedPrefix, new ChannelDeclaration
                { Kind = SampleKind.Continuous,
                    Delivery = Delivery.LossyLatest,
                    Delay = DelayRole.TrueNow,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    Requires = new[]
                    {
                        new CommandRequirement { Kind = SubTopicKind, Needs = new[] { ChannelArguments.SubTopic } },
                    },
                });
            }

            /// <summary>Locks exactly the sub-topics ending in <c>locked</c>.</summary>
            private sealed class SubTopicGate : ICommandGateEvaluator
            {
                public string Kind => SubTopicKind;

                public GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments) =>
                    arguments.TryGet(ChannelArguments.SubTopic, out var subTopic)
                        && subTopic is string text
                        && text.EndsWith("locked", StringComparison.Ordinal)
                        ? GateVerdict.NotUnlocked("locked", new MissingUnlock { Kind = UnlockKind.Tech, Id = "t", Name = "T" })
                        : GateVerdict.Pass();
            }

            private sealed class TechGate : ICommandGateEvaluator
            {
                private readonly Action _onEvaluate;

                public TechGate(Action onEvaluate) => _onEvaluate = onEvaluate;

                public string Kind => TechKind;

                public GateVerdict Evaluate(CommandRequirement requirement, IGateArguments arguments)
                {
                    _onEvaluate();
                    return GateVerdict.NotUnlocked(
                        "Flight Control has not been researched",
                        new MissingUnlock
                        {
                            Kind = UnlockKind.Tech,
                            Id = "flightControl",
                            Name = "Flight Control",
                            ScienceCost = 45,
                        });
                }
            }
        }
    }
}
