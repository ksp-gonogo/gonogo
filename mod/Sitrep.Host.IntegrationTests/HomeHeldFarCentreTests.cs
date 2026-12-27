using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Host;
using Xunit;
using Xunit.Abstractions;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A screen opened far from home is shown the newest figure of the home command's
    /// that has reached it, whether or not a screen at home was already watching, and
    /// what is kept for it stays the length of the longest delay.
    /// </summary>
    public class HomeHeldFarCentreTests
    {
        private const string Home = "ground:Cape";
        private const string Craft = "vessel:G";
        private const double Light = 600;
        private const double Step = 10;

        private readonly ITestOutputHelper _output;

        public HomeHeldFarCentreTests(ITestOutputHelper output) => _output = output;

        [Theory]
        [InlineData(false, Craft)]
        [InlineData(true, Craft)]
        [InlineData(true, ChannelEngine.ActiveCraftVantage)]
        public async Task AScreenFarFromHomeIsShownTheNewestFigureThatReachedIt(bool homeWatches, string centre)
        {
            using var engine = Start();
            try
            {
                Tick(engine, 0, Light);
                await using var home = homeWatches ? await WatchAsync(engine, Home) : null;
                var opened = 3 * Light;
                for (var ut = Step; ut <= opened; ut += Step)
                {
                    Tick(engine, ut, Light);
                }

                await using var page = await WatchAsync(engine, centre);
                var first = (await DrainAllStreamDataAsync(page, TestBudgets.Quiet)).First(frame => frame.Topic == HomeLedgerTestUplink.LedgerTopic);

                Assert.InRange(first.Meta.ValidAt, opened - Light - Step, opened - Light);
                Assert.Equal(first.Meta.ValidAt, first.Payload);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Theory]
        [InlineData(600)]
        [InlineData(7200)]
        public async Task WhatIsKeptForAnEmptyFarCentreIsTheLengthOfItsDelay(double light)
        {
            using var engine = Start();
            try
            {
                Tick(engine, 0, light);
                await using var home = await WatchAsync(engine, Home);
                for (var ut = Step; ut <= 3 * light; ut += Step)
                {
                    Tick(engine, ut, light);
                }
                await DrainAllStreamDataAsync(home, TestBudgets.Quiet);

                var kept = Kept(engine);
                _output.WriteLine(kept.Count + " readings kept at " + light + " s");
                Assert.InRange(kept.Count, light / Step, light / Step + 10);
                Assert.True(kept[1].ValidAt >= 2 * light - 5 * Step, "readings from UT " + kept[1].ValidAt + " are still kept");
            }
            finally
            {
                engine.Stop();
            }
        }

        private static ChannelEngine Start()
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.RegisterCommandCentreSource(new Source("centres", new Centre(Home, CommandCentreKind.GroundStation), new Centre(Craft, CommandCentreKind.CrewedVessel)));
            engine.RegisterCommandCentreSeatSource(new Source("seat", new Centre(Craft, CommandCentreKind.CrewedVessel)));
            engine.Start();
            return engine;
        }

        private static void Tick(ChannelEngine engine, double ut, double light)
        {
            engine.SetHomeCommandDelays(new Dictionary<string, double> { [Home] = 0.0, [Craft] = light, [ChannelEngine.ActiveCraftVantage] = light });
            engine.TickAndWait(ut, HomeLedgerTestUplink.Snapshot(ut, ledger: ut), TestBudgets.Op);
        }

        private static async Task<TestClient> WatchAsync(ChannelEngine engine, string centre)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));
            await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = HomeLedgerTestUplink.LedgerTopic }));
            return client;
        }

        private static IReadOnlyList<ArchiveSample> Kept(ChannelEngine engine)
        {
            const BindingFlags hidden = BindingFlags.NonPublic | BindingFlags.Instance;
            var courier = typeof(ChannelEngine).GetField("_courier", hidden)!.GetValue(engine)!;
            return ((Archive)courier.GetType().GetMethod("ArchiveFor", hidden)!.Invoke(courier, new object[] { ChannelEngine.HomeCommandNode })!).Samples(HomeLedgerTestUplink.LedgerTopic);
        }

        private sealed class Source : ICommandCentreSource
        {
            private readonly ICommandCentre[] _centres;

            public Source(string id, params ICommandCentre[] centres)
            {
                ProviderId = id;
                _centres = centres;
            }

            public string ProviderId { get; }

            public IEnumerable<ICommandCentre> Enumerate() => _centres;
        }

        private sealed class Centre : ICommandCentre
        {
            public Centre(string id, CommandCentreKind kind)
            {
                Id = id;
                Kind = kind;
            }

            public string Id { get; }
            public string DisplayName => Id;
            public CommandCentreKind Kind { get; }
            public int? BodyIndex => null;
            public double? Latitude => null;
            public double? Longitude => null;
            public bool IsActiveNow() => true;
        }
    }
}
