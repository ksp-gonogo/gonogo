using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Each command centre's catalog lists a craft's camera parts as the
    /// craft's own report of them has reached that centre: the far station
    /// three hundred light-seconds from the relay, the home station six
    /// hundred.
    /// </summary>
    public class CatalogCameraPartsTests
    {
        private const double T0 = 1000.0;

        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;

        private static readonly uint[] Whole = { 10, 20, 4_000_000_000 };
        private static readonly string[] WholeIds = { "10", "20", "4000000000" };

        private sealed class Cameras : ICraftCameraParts
        {
            private uint[]? _relay = Whole;

            public string ProviderId => "test-cameras";

            public uint[]? OnRelay
            {
                set => Volatile.Write(ref _relay, value);
            }

            public IReadOnlyList<uint>? CameraPartsOf(string vesselId) => vesselId == Relay ? Volatile.Read(ref _relay) : null;
        }

        private sealed class Seated : System.IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            public Cameras Cameras = null!;
            private readonly List<(TestClient Client, CentreView View)> _seats = new List<(TestClient, CentreView)>();

            public async Task<CentreView> SitAtAsync(string centre)
            {
                var seat = await World.SitDownAtAsync(centre, SystemViewProvider.CatalogTopic);
                _seats.Add(seat);
                return seat.View;
            }

            public async Task TickAsync(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    World.Tick(ut);
                }
                foreach (var (client, view) in _seats)
                {
                    await ReckonedVantageWorld.SettleAsync(client, view);
                }
            }

            public async ValueTask DisposeAsync()
            {
                foreach (var (client, _) in _seats)
                {
                    await client.DisposeAsync();
                }
                await World.DisposeAsync();
            }
        }

        private static async Task<Seated> StartAsync(ScriptedContactGame? game = null)
        {
            var cameras = new Cameras();
            var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine =>
            {
                engine.Kernel.RegisterCapability(new CapabilityDescriptor { Id = CraftCameraPartsCapability.Id, Exclusive = false });
                engine.Kernel.RegisterProvider(new ProviderRegistration { Capability = CraftCameraPartsCapability.Id, Id = "test-cameras", Factory = _ => cameras });
                engine.ResolveCapabilities();
            });
            return new Seated { World = world, Cameras = cameras };
        }

        /// <summary>The camera parts a centre lists for the relay, or null where it lists none said.</summary>
        private static string[]? Listed(CentreView view, string vesselId = Relay)
        {
            var field = view.Vessel(vesselId)!.Value.GetProperty("cameraPartIds");
            return field.ValueKind == JsonValueKind.Null ? null : field.EnumerateArray().Select(id => id.GetString()!).ToArray();
        }

        /// <summary>
        /// The relay splits, and the part that leaves takes two cameras with it.
        /// Its name, its situation and its orbit are as they were. Each centre
        /// lists the cameras it had until the relay's report of the split has
        /// crossed to it, the nearer centre first.
        /// </summary>
        [Fact]
        public async Task ASplitChangesACentresListOnlyOnceTheCraftsReportOfItHasReachedThatCentre()
        {
            await using var seated = await StartAsync();
            var far = await seated.SitAtAsync(Far);
            var home = await seated.SitAtAsync(Home);
            await seated.TickAsync(1, 2, 700, 702);
            Assert.Equal(WholeIds, Listed(far));
            Assert.Equal(WholeIds, Listed(home));

            seated.Cameras.OnRelay = new uint[] { 10 };
            await seated.TickAsync(T0, T0 + 2, T0 + 299);
            Reckoned.True(Listed(far)!.Length == 3, "the far station listed a split three hundred light-seconds away before the craft's report could arrive");

            await seated.TickAsync(T0 + 303, T0 + 304, T0 + 305);
            Assert.Equal(new[] { "10" }, Listed(far));
            Reckoned.True(Listed(home)!.Length == 3, "home listed a split when the far station heard of it, three hundred seconds before its own report could arrive");

            await seated.TickAsync(T0 + 599);
            Reckoned.True(Listed(home)!.Length == 3, "home listed a split six hundred light-seconds away before the craft's report could arrive");

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal(new[] { "10" }, Listed(home));
        }

        /// <summary>The relay burns and splits at the same instant. Where it is can be seen, a hundred seconds away in a straight line; which parts it holds is its own to say, six hundred by radio.</summary>
        [Fact]
        public async Task SeeingACraftSaysNothingOfItsCameraParts()
        {
            await using var seated = await StartAsync(new ScriptedContactGame { RelaySeenFromHomeSeconds = 100.0 });
            var home = await seated.SitAtAsync(Home);
            await seated.TickAsync(1, 2, 700, 702);
            var before = home.Vessel(Relay)!.Value.GetProperty("orbit").GetProperty("sma").GetDouble();

            seated.World.Game.BurnRelay(T0);
            seated.Cameras.OnRelay = new uint[] { 10 };
            await seated.TickAsync(T0, T0 + 2, T0 + 103, T0 + 104, T0 + 105);
            Reckoned.True(home.Vessel(Relay)!.Value.GetProperty("orbit").GetProperty("sma").GetDouble() != before, "home has not seen a burn though its light has arrived");
            Reckoned.True(Listed(home)!.Length == 3, "home learned which parts a craft holds by looking at it");

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal(new[] { "10" }, Listed(home));
        }

        /// <summary>
        /// A provider says nothing of a craft that is not loaded. The craft goes
        /// on being read, at its refresh and when it takes on crew, and each of
        /// those reports reaches the centre saying nothing of its cameras.
        /// </summary>
        [Fact]
        public async Task ACraftNobodySaysTheCamerasOfAnyMoreKeepsTheOnesTheCentreLastHeard()
        {
            await using var seated = await StartAsync();
            var far = await seated.SitAtAsync(Far);
            await seated.TickAsync(1, 2, 300, 302);
            Assert.Equal(WholeIds, Listed(far));

            seated.Cameras.OnRelay = null;
            seated.World.Game.RelayCrew = 2;
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);
            Assert.Equal(2, far.Vessel(Relay)!.Value.GetProperty("crewCount").GetInt32());
            Assert.Equal(WholeIds, Listed(far));

            await seated.TickAsync(T0 + 700, T0 + 702, T0 + 1003, T0 + 1004, T0 + 1005);
            Assert.Equal(WholeIds, Listed(far));
        }

        [Fact]
        public async Task ACraftNoProviderSpeaksForListsItsCamerasAsUnknown()
        {
            await using var seated = await StartAsync();
            var far = await seated.SitAtAsync(Far);
            await seated.TickAsync(1, 2, 300, 302);

            Assert.Null(Listed(far, ScriptedContactGame.ActiveGuid));
        }

        [Fact]
        public async Task WithNoCameraProviderEveryCraftListsItsCamerasAsUnknown()
        {
            var world = await ReckonedVantageWorld.StartAsync();
            await using var seated = new Seated { World = world, Cameras = new Cameras() };
            var far = await seated.SitAtAsync(Far);
            await seated.TickAsync(1, 2, 300, 302);

            Assert.Null(Listed(far));
        }
    }
}
