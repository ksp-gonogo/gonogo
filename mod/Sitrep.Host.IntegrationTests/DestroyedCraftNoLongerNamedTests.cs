using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The game names the craft it destroyed for a while and then names no craft
    /// at all, still in the flight scene. A command centre hears of the craft's
    /// end one delay after the end, whenever the game stops naming the wreck.
    /// </summary>
    public class DestroyedCraftNoLongerNamedTests
    {
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string Flight = "wreck.flight";
        private const string Identity = "wreck.identity";
        private const string Plain = "wreck.plain";
        private const string Scene = "wreck.scene";
        private const string Record = "wreck.record";
        private const string Link = ChannelEngine.ConnectivityMetaTopic;
        private const double Delay = 30.0;
        private const double Start = 1000.0;
        private const double EndedAt = 1101.0;

        [Fact]
        public async Task AWreckNoLongerNamedAfterItsEndWasHeardIsNotShownAgain()
        {
            var frames = await FlyAsync(noLongerNamedAt: EndedAt + Delay + 10.0);

            foreach (var topic in new[] { Flight, Identity, Plain })
            {
                var heard = frames.FindIndex(frame => frame.Topic == topic && frame.Payload == null);
                Assert.True(heard >= 0, topic + " was never withdrawn");
                Assert.DoesNotContain(frames.Skip(heard), frame => frame.Topic == topic && frame.Payload != null);
            }
        }

        [Fact]
        public async Task AWreckNoLongerNamedBeforeItsEndIsHeardStillEndsOneDelayAfterItEnded()
        {
            var frames = await FlyAsync(noLongerNamedAt: EndedAt + 10.0);

            foreach (var topic in new[] { Flight, Identity, Plain })
            {
                var withdrawal = frames.First(frame => frame.Topic == topic && frame.Payload == null);
                Assert.Equal(EndedAt + Delay, withdrawal.Meta.DeliveredAt, 0);
            }
        }

        /// <summary>The link report goes with the craft: its last "connected" is no reading of a craft the ground knows is gone.</summary>
        [Fact]
        public async Task TheLinkReportOfACraftThatEndedInContactReadsNothingOnceItsEndIsHeard()
        {
            var frames = await FlyAsync(noLongerNamedAt: double.PositiveInfinity, until: EndedAt + (2 * Delay));

            var withdrawal = frames.First(frame => frame.Topic == Link && frame.Payload == null);
            Assert.Equal(EndedAt + Delay, withdrawal.Meta.DeliveredAt, 0);
            Assert.DoesNotContain(frames.Skip(frames.IndexOf(withdrawal)), frame => frame.Topic == Link && frame.Payload != null);
        }

        /// <summary>An Uplink reads the scene whether or not the craft in it is a wreck. The present state it reads there is not of a craft the ground knows is gone, and the record of how the craft ended still arrives.</summary>
        [Fact]
        public async Task WhatAnUplinkReadsOfTheSceneAfterTheEndIsNotShownAsTheCrafts()
        {
            var frames = await FlyAsync(noLongerNamedAt: double.PositiveInfinity, until: EndedAt + (3 * Delay));

            var withdrawn = frames.FindIndex(frame => frame.Topic == Scene && frame.Payload == null);
            Assert.True(withdrawn >= 0, "never withdrawn");
            Assert.DoesNotContain(frames.Skip(withdrawn), frame => frame.Topic == Scene && frame.Payload != null);
            Assert.Contains(frames, frame => frame.Topic == Record && frame.Meta.ValidAt == EndedAt);
        }

        private static async Task<List<StreamData<object?>>> FlyAsync(double noLongerNamedAt, double? until = null)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new CraftUplink());
            engine.Start();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                foreach (var topic in new[] { Flight, Identity, Plain, Link, Scene, Record })
                {
                    await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                }
                for (var ut = Start; ut <= (until ?? noLongerNamedAt + (2 * Delay) + 10.0); ut += 1.0)
                {
                    TickAndWaitForOutboxes(engine, ut, Snapshot(ut, noLongerNamedAt), TestBudgets.Op);
                }
                return await DrainAllStreamDataAsync(client, TestBudgets.Quiet);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static KspSnapshot Snapshot(double ut, double noLongerNamedAt)
        {
            var values = new Dictionary<string, object?> { ["scene"] = "FLIGHT" };
            if (ut >= EndedAt)
            {
                if (ut < noLongerNamedAt)
                {
                    values[VesselViewProvider.DestroyedActiveVesselKey] = Craft;
                }
                return new KspSnapshot { Ut = ut, Values = values };
            }
            values["vessel"] = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = Craft, ["name"] = "Probe" },
                ["reading"] = ut,
            };
            values["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = Craft, ["name"] = "Probe" };
            values["delay"] = Delay;
            values["connected"] = true;
            return new KspSnapshot { Ut = ut, Values = values };
        }

        /// <summary>Two readings and a link report kept in the craft's lane and one reading read from the active craft alone, with the delay and link the game measures while the craft flies.</summary>
        private sealed class CraftUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            private static ChannelDeclaration Channel(string topic, Delivery delivery = Delivery.LossyLatest) => new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = delivery,
                Emission = new EmissionPolicy(keyframeIntervalUt: 10, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
            };

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "wreck-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration> { Channel(Flight), Channel(Identity), Channel(Plain), Channel(Link), Channel(Scene), Channel(Record, Delivery.ReliableOrdered) },
            };

            private static object? Vessel(KspSnapshot? snapshot, string key) =>
                snapshot != null
                && snapshot.Values.TryGetValue("vessel", out var vessel)
                && vessel is Dictionary<string, object?> entry
                && entry.TryGetValue(key, out var value)
                    ? value
                    : null;

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Flight, snapshot => Vessel(snapshot, "reading"));
                host.AddChannelSource(Plain, snapshot => Vessel(snapshot, "reading"));
                host.AddChannelSource(Identity, snapshot => Vessel(snapshot, "identity") is Dictionary<string, object?> identity ? identity["name"] : null);
                ((ICraftLaneHost)host).FollowActiveCraft(Flight);
                ((ICraftLaneHost)host).FollowActiveCraft(Identity);
                ((ICraftLaneHost)host).FollowActiveCraft(Link);
                var link = host.Publisher(Link);
                host.AddSampledSource(
                    snapshot => Vessel(snapshot, "reading"),
                    flying =>
                    {
                        // Like the game's own link report, nothing is said of a craft that no longer exists.
                        if (flying is double ut)
                        {
                            link.Publish(new CommsLink { Connected = true }, ut);
                        }
                    });
                var scene = host.Publisher(Scene);
                var record = host.Publisher(Record);
                host.AddSampledSource(
                    snapshot => snapshot?.Ut,
                    now =>
                    {
                        if (now is double ut)
                        {
                            scene.Publish("windows", ut);
                            record.Publish("until " + ut, ut);
                        }
                    });
                host.SetSignalDelaySource(snapshot => new CommsDelay
                {
                    OneWaySeconds = snapshot != null && snapshot.Values.TryGetValue("delay", out var raw) && raw != null ? Convert.ToDouble(raw) : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(snapshot =>
                    snapshot != null && snapshot.Values.TryGetValue("connected", out var raw) && raw != null ? Convert.ToBoolean(raw) : (bool?)null);
            }
        }
    }
}
