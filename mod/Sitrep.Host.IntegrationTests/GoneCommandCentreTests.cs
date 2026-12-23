using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;
using StreamData = Sitrep.Contract.StreamData<object?>;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A connection standing at a crewed craft it chose as its command centre, when that
    /// craft stops existing: a revert to before it was launched, a crash, a recovery.
    /// Nothing is timed to a centre that does not exist, so left there the connection
    /// would be sent nothing but the instant Topics until its page was reloaded.
    /// </summary>
    public class GoneCommandCentreTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;

        private const string G = "G";
        private const string Craft = "vessel:G";
        private const string Home = "ground:Cape";
        private const double GroundDelay = 3.0;

        [Fact]
        public async Task AScreenAtACraftARevertRemovedIsToldAndReadsFromHome()
        {
            var crewed = new CentreSource(Craft);
            using var engine = StartedEngine(crewed);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);

                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                crewed.State = Listing.Absent;
                WriteRows(engine, crewed);
                engine.TickAndWait(100.0, HomeLedgerTestUplink.Snapshot(100.0), Timeout);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                TickAll(engine, 9.0, 100.1, 100.2, 100.3, 100.4, 100.5, 100.6, 100.7, 104.0, 110.0);

                var (errors, frames) = await DrainAsync(client);
                var error = Assert.Single(errors);
                Assert.Equal(FaultCode.UnknownVantage, error.Code);
                Assert.True(string.IsNullOrEmpty(error.RequestId));
                Assert.Contains(frames, f => f.Topic == HomeLedgerTestUplink.CraftTopic
                    && f.Meta.Vantage == Home && f.Payload != null && Convert.ToDouble(f.Payload) == 9.0);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The craft can come back, as when the save it is in is loaded again, and can then be chosen again.</summary>
        [Fact]
        public async Task AScreenReleasedFromACraftKeepsItsRateAndCanChooseTheCraftAgain()
        {
            var crewed = new CentreSource(Craft);
            using var engine = StartedEngine(crewed);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);
                await client.SendAsync(EnvelopeCodec.WriteSetRate(new SetRate { Topic = HomeLedgerTestUplink.CraftTopic, Tier = DataRateTierNames.Fast }));
                // The answer follows the rate on the same connection, so the rate has been taken by the time it is here.
                Assert.Equal(Craft, (await SendFromHereAsync(client, "before")).Vantage);
                Assert.True(FastDemand(engine));

                Remove(engine, crewed);
                TickAll(engine, 9.0, 201.0, 202.0, 203.0, 204.0, 205.0, 206.0);
                Assert.Single((await DrainAsync(client)).Errors);
                Assert.True(FastDemand(engine));
                Assert.Equal(Home, (await SendFromHereAsync(client, "released")).Vantage);

                crewed.State = Listing.Active;
                WriteRows(engine, crewed);
                TickAll(engine, 9.0, 207.0);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = Craft }));
                Assert.Equal(Craft, (await SendFromHereAsync(client, "again")).Vantage);
                TickAll(engine, 9.0, 208.0, 209.0, 210.0, 211.0, 212.0, 213.0);
                Assert.Empty((await DrainAsync(client)).Errors);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A craft can drop off the list for a moment and return. Neither the time nor the count of ticks alone is enough.</summary>
        [Theory]
        [InlineData(0, 4)]
        [InlineData(60, 12)]
        public async Task ACraftMissingForAMomentKeepsItsScreen(int goneAfterSeconds, int ticksMissing)
        {
            var crewed = new CentreSource(Craft);
            using var engine = StartedEngine(crewed);
            engine.CentreGoneAfter = TimeSpan.FromSeconds(goneAfterSeconds);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);
                var ut = 200.0;
                // The second gap starts its own count, or two short ones would add up to a long one.
                for (var gap = 0; gap < 2; gap++)
                {
                    Remove(engine, crewed);
                    for (var i = 0; i < ticksMissing; i++)
                    {
                        Tick(engine, ut += 1.0, craft: 9.0);
                    }
                    crewed.State = Listing.Active;
                    WriteRows(engine, crewed);
                    Tick(engine, ut += 1.0, craft: 9.0);
                }

                Assert.Empty((await DrainAsync(client)).Errors);
                Assert.Equal(Craft, (await SendFromHereAsync(client, "still")).Vantage);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Fact]
        public async Task ACraftMissingForAsLongAsALoadTakesKeepsItsScreen()
        {
            var crewed = new CentreSource(Craft);
            using var engine = StartedEngine(crewed);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);
                engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Remove(engine, crewed);
                TickAll(engine, 9.0, 201.0, 202.0, 203.0, 204.0, 205.0, 206.0, 207.0, 208.0);
                crewed.State = Listing.Active;
                WriteRows(engine, crewed);
                engine.SetGameState(GamePhase.Ready, "FLIGHT");
                TickAll(engine, 9.0, 209.0, 210.0);

                Assert.Empty((await DrainAsync(client)).Errors);
                Assert.Equal(Craft, (await SendFromHereAsync(client, "loaded")).Vantage);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>Whether the list of craft can be read at all is the game's to say, and while it cannot an absence means nothing.</summary>
        [Fact]
        public async Task ACraftMissingWhileTheListCannotBeReadKeepsItsScreen()
        {
            var crewed = new CentreSource(Craft);
            using var engine = StartedEngine(crewed);
            var readable = true;
            engine.SetHomeReadable(() => readable);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);
                readable = false;
                Remove(engine, crewed);
                TickAll(engine, 9.0, 201.0, 202.0, 203.0, 204.0, 205.0, 206.0, 207.0, 208.0);
                Assert.Empty((await DrainAsync(client)).Errors);

                readable = true;
                TickAll(engine, 9.0, 209.0, 210.0, 211.0, 212.0, 213.0);
                Assert.Single((await DrainAsync(client)).Errors);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A centre that exists but is out of action, and a craft still listed only to be sent messages, both keep their screens.</summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ACentreThatStillExistsKeepsItsScreenAndItsCommands(bool asListener)
        {
            var crewed = new CentreSource(Craft);
            var listener = new CentreSource(Craft) { State = asListener ? Listing.Inactive : Listing.Absent };
            using var engine = StartedEngine(crewed, listener);
            try
            {
                await using var client = await SeatedAtTheCraftAsync(engine);
                crewed.State = asListener ? Listing.Absent : Listing.Inactive;
                WriteRows(engine, crewed);
                TickAll(engine, 9.0, 201.0, 202.0, 203.0, 204.0, 205.0, 206.0, 207.0, 208.0);

                Assert.Empty((await DrainAsync(client)).Errors);
                Assert.Equal(Craft, (await SendFromHereAsync(client, "inactive")).Vantage);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Remove(ChannelEngine engine, CentreSource crewed)
        {
            crewed.State = Listing.Absent;
            WriteRows(engine, crewed);
        }

        private static async Task<TestClient> SeatedAtTheCraftAsync(ChannelEngine engine)
        {
            Tick(engine, 1.0, craft: 5.0);
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = Craft }));
            await SubscribeAsync(client, HomeLedgerTestUplink.CraftTopic, Timeout);
            TickAll(engine, 6.0, 2.0, 200.0);
            var (errors, frames) = await DrainAsync(client);
            Assert.Empty(errors);
            Assert.Contains(frames, f => f.Topic == HomeLedgerTestUplink.CraftTopic && f.Meta.Vantage == Craft);
            return client;
        }

        private static ChannelEngine StartedEngine(CentreSource crewed, CentreSource? listeners = null)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterCommandCentreSource(new CentreSource(Home, CommandCentreKind.GroundStation));
            engine.RegisterCommandCentreSource(crewed);
            if (listeners != null)
            {
                engine.RegisterCommandCentreListenerSource(listeners);
            }
            engine.RegisterUplink(new HomeLedgerTestUplink());
            engine.RegisterUplink(new WhereFromUplink());
            engine.CentreGoneAfter = TimeSpan.Zero;
            engine.Start();
            WriteRows(engine, crewed);
            return engine;
        }

        /// <summary>The rows the delay Uplink writes: the craft reads itself at once, and a craft that is no centre has none.</summary>
        private static void WriteRows(ChannelEngine engine, CentreSource crewed)
        {
            var rows = new Dictionary<string, double> { [Home] = GroundDelay };
            if (crewed.State == Listing.Active)
            {
                rows[Craft] = 0.0;
            }
            engine.SetActiveVesselDelays(rows);
        }

        private static void Tick(ChannelEngine engine, double ut, double craft) =>
            engine.TickAndWait(ut, HomeLedgerTestUplink.Snapshot(ut, craft: craft, delay: GroundDelay, connected: true), Timeout);

        private static void TickAll(ChannelEngine engine, double craft, params double[] uts)
        {
            foreach (var ut in uts)
            {
                Tick(engine, ut, craft);
            }
        }

        /// <summary>Everything the client was sent until the line went quiet, the refusals apart from the readings.</summary>
        private static async Task<(List<ErrorMsg> Errors, List<StreamData> Frames)> DrainAsync(TestClient client)
        {
            var errors = new List<ErrorMsg>();
            var frames = new List<StreamData>();
            while (true)
            {
                string raw;
                try
                {
                    raw = await client.ReceiveAsync(Quiet);
                }
                catch (OperationCanceledException)
                {
                    return (errors, frames);
                }
                switch (EnvelopeCodec.ParseServerMessage(raw))
                {
                    case ErrorMsg error:
                        errors.Add(error);
                        break;
                    case StreamData frame:
                        frames.Add(frame);
                        break;
                }
            }
        }

        private static bool FastDemand(ChannelEngine engine) =>
            engine.Cadence.DemandReport().Any(r => r.Topic == HomeLedgerTestUplink.CraftTopic && r.Tier == DataRateTierNames.Fast);

        /// <summary>Sends a command that names no centre, and answers with the stamp saying where it left from.</summary>
        private static async Task<Meta> SendFromHereAsync(TestClient client, string requestId)
        {
            await client.SendAsync(EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
            {
                Type = "command-request",
                RequestId = requestId,
                Command = WhereFromUplink.Command,
                Args = null,
                SentAt = 0.0,
            }));
            return (await ReceiveTypedAsync<CommandResponse<object?>>(client, Timeout)).Meta;
        }

        private sealed class WhereFromUplink : ISitrepUplink
        {
            public const string Command = "goneCentre.echo";

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "test-gone-centre",
                Version = "1.0.0",
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Command, Delay = DelayRole.TrueNow },
                },
            };

            public void Register(IUplinkHost host) =>
                host.AddVantageCommandHandler<object?, object?>(Command, (_, vantage) => null);
        }

        private enum Listing
        {
            Active,
            Inactive,
            Absent,
        }

        private sealed class CentreSource : ICommandCentreSource
        {
            private readonly string _id;
            private readonly CommandCentreKind _kind;

            public CentreSource(string id, CommandCentreKind kind = CommandCentreKind.CrewedVessel)
            {
                _id = id;
                _kind = kind;
            }

            public Listing State { get; set; } = Listing.Active;

            public string ProviderId => "gone-centre-" + _id;

            public IEnumerable<ICommandCentre> Enumerate()
            {
                if (State != Listing.Absent)
                {
                    yield return new Centre(_id, _kind, State == Listing.Active);
                }
            }
        }

        private sealed class Centre : ICommandCentre
        {
            private readonly bool _active;

            public Centre(string id, CommandCentreKind kind, bool active)
            {
                Id = id;
                Kind = kind;
                _active = active;
            }

            public string Id { get; }
            public string DisplayName => Id;
            public CommandCentreKind Kind { get; }
            public int? BodyIndex => null;
            public double? Latitude => null;
            public double? Longitude => null;
            public bool IsActiveNow() => _active;
        }
    }
}
