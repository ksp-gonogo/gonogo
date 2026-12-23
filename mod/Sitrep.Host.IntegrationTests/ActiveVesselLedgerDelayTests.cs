using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Every ordinary channel records under the engine's single node and describes the
    /// active craft, so a pilot pinned to that craft reads it at zero, any other centre at
    /// its own route to the craft, and a centre with no route at the ground's signal delay.
    ///
    /// <para>The rows are written by <see cref="AuthorityMatrixPass.PopulateActiveVessel"/>
    /// through <see cref="ChannelEngine.SetActiveVesselDelays"/>, and the ground's
    /// signal delay arrives the production way, through the signal-delay source on a
    /// tick.</para>
    /// </summary>
    public class ActiveVesselLedgerDelayTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        private const string G = "G";
        private const string H = "H";
        private const string PilotOfG = "vessel:G";
        private const string PilotOfH = "vessel:H";
        private const string Home = "ground:Cape";
        private const string OtherGround = "ground:Goldstone";
        private const string Unroutable = "ground:Dark";

        /// <summary>The active craft's signal delay home, which the whole-network default carries.</summary>
        private const double ActiveVesselDelay = 240.0;

        private static readonly ICommandCentre[] Centres =
        {
            new FakeCentre(PilotOfG, CommandCentreKind.CrewedVessel),
            new FakeCentre(PilotOfH, CommandCentreKind.CrewedVessel),
            new FakeCentre(Home, CommandCentreKind.GroundStation),
            new FakeCentre(OtherGround, CommandCentreKind.GroundStation),
            new FakeCentre(Unroutable, CommandCentreKind.GroundStation),
        };

        /// <summary>A distinct route per centre, so a row quoting the wrong centre's number is caught.</summary>
        private static double? Route(ICommandCentre centre, string guid) => centre.Id switch
        {
            PilotOfG => 9.0,
            PilotOfH => 11.0,
            Home => ActiveVesselDelay,
            OtherGround => 3.0,
            _ => null,
        };

        [Fact]
        public void APilotPinnedToTheActiveCraftReadsItsOrdinaryTelemetryAtZero()
        {
            using var engine = StartedEngine();
            try
            {
                WriteRows(engine, G);
                Tick(engine, 1.0, craft: 1.0);

                var node = engine.NodeFor(HomeLedgerTestUplink.CraftTopic);
                Assert.Equal(ChannelEngine.NodeId, node);
                Assert.Equal(0.0, engine.LedgerDelayFor(PilotOfG, node));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The zero belongs to the active craft's own centre. Every other vantage keeps a
        /// number of its own, and the pilot's rows against other subjects are untouched.
        /// </summary>
        [Fact]
        public void EveryOtherCentreReadsTheActiveCraftAtItsOwnRoute()
        {
            using var engine = StartedEngine();
            try
            {
                engine.SetVesselDelay(H, 55.0);
                var fleetRows = new List<(string, string, double)>();
                new AuthorityMatrixPass().Populate(
                    Centres,
                    new[] { G, H },
                    Route,
                    (vantage, node, seconds) => fleetRows.Add((vantage, node.Substring(ChannelEngine.FleetNodePrefix.Length), seconds)));
                engine.SetAuthorityDelays(fleetRows);
                WriteRows(engine, G);
                Tick(engine, 1.0, craft: 1.0);

                Assert.Equal(11.0, engine.LedgerDelayFor(PilotOfH, ChannelEngine.NodeId));
                Assert.Equal(3.0, engine.LedgerDelayFor(OtherGround, ChannelEngine.NodeId));
                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor(Home, ChannelEngine.NodeId));
                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor(Unroutable, ChannelEngine.NodeId));
                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor("unlisted", ChannelEngine.NodeId));

                // The pilot of G observing H: the routed delay between them, as before.
                Assert.Equal(9.0, engine.LedgerDelayFor(PilotOfG, AuthorityMatrixPass.FleetNode(H)));
                Assert.Equal(55.0, engine.LedgerDelayFor("unlisted", AuthorityMatrixPass.FleetNode(H)));
                Assert.Equal(0.0, engine.LedgerDelayFor(ChannelEngine.MetaVantage, ChannelEngine.NodeId));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// Switching craft moves the zero with it. The pilot of the craft left behind has
        /// no route to the new one here, so it reads the ground's signal delay rather than
        /// keeping the zero it held a pass ago.
        /// </summary>
        [Fact]
        public void SwitchingTheActiveCraftMovesTheZeroOnTheNextPass()
        {
            using var engine = StartedEngine();
            try
            {
                WriteRows(engine, G);
                Tick(engine, 1.0, craft: 1.0);
                Assert.Equal(0.0, engine.LedgerDelayFor(PilotOfG, ChannelEngine.NodeId));

                WriteRows(engine, H, (centre, guid) => centre.Id == PilotOfG ? null : Route(centre, guid));
                Tick(engine, 2.0, craft: 2.0);

                Assert.Equal(0.0, engine.LedgerDelayFor(PilotOfH, ChannelEngine.NodeId));
                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor(PilotOfG, ChannelEngine.NodeId));
                Assert.Equal(3.0, engine.LedgerDelayFor(OtherGround, ChannelEngine.NodeId));

                WriteRows(engine, null);
                Tick(engine, 3.0, craft: 3.0);

                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor(PilotOfH, ChannelEngine.NodeId));
                Assert.Equal(ActiveVesselDelay, engine.LedgerDelayFor(OtherGround, ChannelEngine.NodeId));
                Assert.Equal(0.0, engine.LedgerDelayFor(ChannelEngine.MetaVantage, ChannelEngine.NodeId));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The operator's case end to end: a readout recorded on the active craft is on the
        /// pilot's screen the moment it is recorded, while the home centre still waits the
        /// craft's signal delay for it.
        /// </summary>
        [Fact]
        public async Task ThePilotSeesTheActiveCraftsReadoutAsItIsRecorded()
        {
            using var engine = StartedEngine();
            try
            {
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await SubscribeAsync(client, HomeLedgerTestUplink.CraftTopic, Timeout);
                WriteRows(engine, G);

                Tick(engine, 0.0, craft: 1.0);
                Tick(engine, 10.0, craft: 2.0);
                await DrainAllStreamDataAsync(client, Quiet);

                Assert.Equal(2.0, Read(engine, PilotOfG, 10.0));
                Assert.Null(Read(engine, Home, 10.0));
                Assert.Equal(1.0, Read(engine, Home, ActiveVesselDelay));
                Assert.Equal(2.0, Read(engine, Home, 10.0 + ActiveVesselDelay));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A centre whose route to the active craft was down when a reading was recorded was
        /// sent nothing, and the reading is not repeated while it stays equal. When the route
        /// returns, that centre is sent the reading it missed.
        /// </summary>
        [Fact]
        public async Task ACentreWhoseRouteReturnsIsSentTheReadingItMissedWhileItWasDown()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.RegisterCommandCentreSource(new FixedSource(Centres));
            engine.Start();
            try
            {
                engine.TickAndWait(0.0, null, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = OtherGround }));
                await SubscribeAsync(client, HomeLedgerTestUplink.CraftTopic, Timeout);

                WriteRows(engine, G);
                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>> { [OtherGround] = new[] { ChannelEngine.NodeId } });
                Tick(engine, 1.0, craft: 5.0);
                Tick(engine, 2.0, craft: 5.0);
                await DrainAllStreamDataAsync(client, Quiet);

                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>());
                WriteRows(engine, G);
                foreach (var ut in new[] { 3.0, 4.0, 10.0, 400.0, 401.0 })
                {
                    Tick(engine, ut, craft: 5.0);
                }

                var frames = await DrainAllStreamDataAsync(client, Quiet);
                Assert.Contains(frames, f => f.Topic == HomeLedgerTestUplink.CraftTopic && f.Payload != null);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A screen standing at a centre that lost its route to the craft late in a
        /// flight is still without one when the flight is reverted and another craft
        /// launched. When the route to the new craft comes, the screen is sent what
        /// that craft has reported since the revert, as a reading of the timeline
        /// the revert began.
        /// </summary>
        [Fact]
        public async Task ACentreWhoseRouteWasLostBeforeARevertIsSentTheNewCraftsReadingWhenItsRouteComes()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.RegisterCommandCentreSource(new FixedSource(Centres));
            engine.Start();
            try
            {
                engine.TickAndWait(0.0, null, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = OtherGround }));
                await SubscribeAsync(client, HomeLedgerTestUplink.CraftTopic, Timeout);

                WriteRows(engine, G);
                Tick(engine, 100.0, craft: 5.0);
                Tick(engine, 1900.0, craft: 5.0);
                var unroutable = new Dictionary<string, IReadOnlyCollection<string>> { [OtherGround] = new[] { ChannelEngine.NodeId } };
                engine.SetUnroutable(unroutable);
                Tick(engine, 2010.0, craft: 5.0);
                Tick(engine, 2015.0, craft: 5.0);
                await DrainAllStreamDataAsync(client, Quiet);

                // The revert, with no craft in the editor.
                engine.SetGameState(GamePhase.Loading, "EDITOR");
                WriteRows(engine, null);
                engine.TickAndWait(100.0, HomeLedgerTestUplink.Snapshot(100.0), Timeout);
                engine.SetGameState(GamePhase.Ready, "EDITOR");
                engine.TickAndWait(100.02, HomeLedgerTestUplink.Snapshot(100.02), Timeout);
                engine.TickAndWait(100.04, HomeLedgerTestUplink.Snapshot(100.04), Timeout);

                // Another craft on the pad, read before any route to it is known.
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                engine.TickAndWait(100.06, HomeLedgerTestUplink.Snapshot(100.06), Timeout);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                Tick(engine, 100.1, craft: 7.0);
                Tick(engine, 100.2, craft: 7.0);
                await DrainAllStreamDataAsync(client, Quiet);

                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>());
                WriteRows(engine, H);
                foreach (var ut in new[] { 100.3, 100.4, 104.0, 110.0 })
                {
                    Tick(engine, ut, craft: 7.0);
                }

                var frames = await DrainAllStreamDataAsync(client, Quiet);
                Assert.Contains(frames, f => f.Topic == HomeLedgerTestUplink.CraftTopic && Convert.ToDouble(f.Payload) == 7.0 && f.Meta.TimelineEpoch == 1);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The clock can stand a little ahead of a tick, since the game offers its time
        /// every frame and a tick waits its turn. A reading taken by the tick that finds
        /// a centre's route gone was still missed because of it, so it is sent when the
        /// route returns.
        /// </summary>
        [Fact]
        public async Task ACentreIsSentTheReadingOfTheTickThatFoundItsRouteGoneWhenTheClockStoodAheadOfThatTick()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.RegisterCommandCentreSource(new FixedSource(Centres));
            engine.Start();
            try
            {
                engine.TickAndWait(0.0, null, Timeout);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = OtherGround }));
                await SubscribeAsync(client, HomeLedgerTestUplink.CraftTopic, Timeout);

                WriteRows(engine, G);
                Tick(engine, 1.0, craft: 5.0);
                Tick(engine, 2.0, craft: 5.0);
                engine.AdvanceDue(4.5);
                var before = await DrainAllStreamDataAsync(client, Quiet);
                Assert.Contains(before, f => f.Topic == HomeLedgerTestUplink.CraftTopic && Convert.ToDouble(f.Payload) == 5.0);

                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>> { [OtherGround] = new[] { ChannelEngine.NodeId } });
                Tick(engine, 4.4, craft: 7.0);
                Tick(engine, 5.0, craft: 7.0);

                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>());
                WriteRows(engine, G);
                foreach (var ut in new[] { 6.0, 7.0, 10.0, 400.0 })
                {
                    Tick(engine, ut, craft: 7.0);
                }

                var frames = await DrainAllStreamDataAsync(client, Quiet);
                Assert.Contains(frames, f => f.Topic == HomeLedgerTestUplink.CraftTopic && Convert.ToDouble(f.Payload) == 7.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class FixedSource : ICommandCentreSource
        {
            private readonly ICommandCentre[] _centres;

            public FixedSource(params ICommandCentre[] centres) => _centres = centres;

            public string ProviderId => "active-vessel-ledger-test";

            public IEnumerable<ICommandCentre> Enumerate() => _centres;
        }

        private static ChannelEngine StartedEngine()
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.Start();
            return engine;
        }

        private static void Tick(ChannelEngine engine, double ut, double craft) =>
            engine.TickAndWait(ut, HomeLedgerTestUplink.Snapshot(ut, craft: craft, delay: ActiveVesselDelay, connected: true), Timeout);

        private static void WriteRows(ChannelEngine engine, string? activeGuid, Func<ICommandCentre, string, double?>? route = null)
        {
            var rows = new Dictionary<string, double>();
            new AuthorityMatrixPass().PopulateActiveVessel(Centres, activeGuid, Home, route ?? Route, (id, s) => rows[id] = s);
            engine.SetActiveVesselDelays(rows);
        }

        private static double? Read(ChannelEngine engine, string vantage, double nowUt)
        {
            var value = engine.ReadTopicAtVantage(HomeLedgerTestUplink.CraftTopic, vantage, nowUt);
            return value == null ? (double?)null : Convert.ToDouble(value);
        }

        private sealed class FakeCentre : ICommandCentre
        {
            public FakeCentre(string id, CommandCentreKind kind)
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
