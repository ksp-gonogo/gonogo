using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A statement of the reckoned-vantage rule that the code does not meet:
    /// something reached a command centre sooner than light could have carried
    /// it there, or failed to reach it once light had.
    /// </summary>
    internal sealed class ReckonedVantageViolation : Exception
    {
        public ReckonedVantageViolation(string message)
            : base(message)
        {
        }
    }

    /// <summary>The assertions the reckoned-vantage tests state their rule with.</summary>
    internal static class Reckoned
    {
        public static void Same(string? expected, string? actual, string what)
        {
            if (!string.Equals(expected, actual, StringComparison.Ordinal))
            {
                throw new ReckonedVantageViolation(what + ": it differs.\nexpected: " + Clip(expected) + "\nactual:   " + Clip(actual));
            }
        }

        public static void Differs(string? unexpected, string? actual, string what)
        {
            if (string.Equals(unexpected, actual, StringComparison.Ordinal))
            {
                throw new ReckonedVantageViolation(what + ": it has not moved.\nstill: " + Clip(actual));
            }
        }

        public static void True(bool condition, string what)
        {
            if (!condition)
            {
                throw new ReckonedVantageViolation(what);
            }
        }

        /// <summary>
        /// Runs a test of a rule the code is known not to meet yet, and passes
        /// only while it still fails on that rule. The landing that makes the
        /// rule true turns this red, and removes the call.
        ///
        /// <para>Set <c>RECKONED_SHOW</c> in the environment to see each rule
        /// fail on its own assertion instead.</para>
        /// </summary>
        /// <param name="until">The landing that is expected to make the rule true.</param>
        public static async Task StillViolatedAsync(string until, Func<Task> rule)
        {
            try
            {
                await rule();
            }
            catch (ReckonedVantageViolation) when (Environment.GetEnvironmentVariable("RECKONED_SHOW") == null)
            {
                return;
            }
            Assert.Fail("This rule now holds, which " + until + " was to bring about. Call the rule directly instead of through StillViolatedAsync.");
        }

        private static string Clip(string? text) =>
            text == null ? "(nothing)" : text.Length <= 600 ? text : text.Substring(0, 600) + "...";
    }

    /// <summary>
    /// A scripted game for the contact plan: two ground stations on Kerbin that
    /// are command centres, an active craft landed out of sight of both, and a
    /// far relay in orbit above all three. Every signal delay is scripted rather
    /// than measured, so a test can put the relay ten light-minutes away and
    /// still plan its windows around one planet.
    /// </summary>
    internal sealed class ScriptedContactGame : IContactGame
    {
        public const string Home = "ground:Home";
        public const string Far = "ground:Far";

        /// <summary>The home station's name, which is not its id.</summary>
        public const string HomeName = "Home Station";

        /// <summary>The stations as a path's hops and its network's nodes name them: each centre id without its <c>ground:</c> prefix.</summary>
        public const string HomeHopId = "Home";
        public const string FarHopId = "Far";
        public const string ActiveGuid = "A";
        public const string RelayGuid = "X";
        public const string Active = "vessel:" + ActiveGuid;
        public const string Relay = "vessel:" + RelayGuid;

        public const double KerbinMu = 3.5316e12;
        public const double KerbinRadius = 600_000.0;
        public const double KerbinSiderealDay = 21_549.425;
        public const double SunMu = 1.1723328e18;
        public const double KerbinSma = 13_599_840_256.0;
        public const int Sun = 0;
        public const int Kerbin = 1;

        /// <summary>The relay's orbit radius before any burn: high enough to see a third of the planet at once.</summary>
        public const double RelayRadius = 3_000_000.0;

        /// <summary>Where on its orbit the relay starts unless a test says otherwise, in radians: midway between the home station and the active craft.</summary>
        public const double RelayStartAngle = Math.PI / 3.0;

        /// <summary>
        /// What a real signal delay is multiplied by in this game. The relay is ten
        /// light-minutes from home by decree and 2,800 km from it by geometry, and
        /// this is what makes the plan's signal delays agree with the decree to
        /// within a few percent.
        /// </summary>
        public const double LightFactor = 64_000.0;

        private static readonly IReadOnlyList<SystemBody> Bodies = new[]
        {
            new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
            new SystemBody(Sun, new OrbitElements(KerbinSma, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, SunMu), 21_549.425, 0.0),
        };

        private readonly object _gate = new object();
        private readonly double _relayStartAngle;
        private OrbitElements _relayOrbit;
        private bool _relayExists = true;

        /// <param name="relayStartAngle">Where on its orbit the relay starts, in radians from the home station's meridian at UT 0.</param>
        public ScriptedContactGame(double relayStartAngle = RelayStartAngle)
        {
            _relayStartAngle = relayStartAngle;
            _relayOrbit = new OrbitElements(RelayRadius, 0.0, 0.0, 0.0, 0.0, relayStartAngle, 0.0, KerbinMu);
        }

        /// <summary>The relay's signal delay from the home centre, in seconds.</summary>
        public double RelayFromHomeSeconds { get; set; } = 600.0;

        /// <summary>The relay's signal delay from the far centre, in seconds.</summary>
        public double RelayFromFarSeconds { get; set; } = 300.0;

        /// <summary>The active craft's signal delay from every centre, in seconds.</summary>
        public double ActiveSeconds { get; set; } = 1.0;

        /// <summary>Whether the active craft's signal delay reads as none while it has no link, as the game's own does, rather than holding its figure.</summary>
        public bool DarkMeasuresNoDelay { get; set; }

        private double? _break;

        /// <summary>The hop the active craft was routed through stops carrying, this many light-seconds out from it: reported once, on the next tick.</summary>
        public void BreakActivePath(double lightSecondsOut)
        {
            lock (_gate)
            {
                _break = lightSecondsOut;
            }
        }

        /// <summary>The break to report this tick, if one is waiting.</summary>
        public double? TakeBreak()
        {
            lock (_gate)
            {
                var taken = _break;
                _break = null;
                return taken;
            }
        }

        /// <summary>
        /// Whether the game has measured a path to the active craft yet. False
        /// stands for the first ticks after a switch, when the craft reads
        /// connected but no light-time to it has been measured.
        /// </summary>
        public bool ActivePathMeasured { get; set; } = true;

        /// <summary>
        /// Whether a craft whose path is unmeasured has no row of its own at any
        /// centre either, which is how the game's own routing pass leaves it.
        /// </summary>
        public bool UnmeasuredLeavesNoRows { get; set; }

        /// <summary>Whether the active craft has a link home.</summary>
        public bool ActiveConnected { get; set; } = true;

        /// <summary>The link the game's listing of the active craft carries, which can lag its own link report; null leaves it off the listing.</summary>
        public bool? ActiveListedLink { get; set; }

        /// <summary>Whether the active craft's link is reported at all; false stands for a report that has not reached anyone yet.</summary>
        public bool ReportsActiveLink { get; set; } = true;

        /// <summary>What the active craft's own telemetry topic reads, which a test moves each tick.</summary>
        public double ActiveValue { get; set; }

        /// <summary>Whether the relay has a link home.</summary>
        public bool RelayConnected { get; set; } = true;

        /// <summary>The hops of the relay's route home as the game's roster lists them; null lists no route.</summary>
        public int? RelayRouteHops { get; set; }

        /// <summary>Whether the far station has a link to the relay. Without one the home station's link is what the relay reaches the ground by.</summary>
        public bool FarLinkedToRelay { get; set; } = true;

        /// <summary>Whether the far centre has a route to the relay. Without one it is listed as unable to reach it.</summary>
        public bool FarRoutedToRelay { get; set; } = true;

        /// <summary>Whether the relay's route ends somewhere other than a ground station, so the home centre cannot hear it.</summary>
        public bool RelayOffTheGround { get; set; }

        /// <summary>
        /// The route the game carries the active craft's samples to a centre by,
        /// as a comms backend solves it, keyed by centre. A centre listed here is
        /// timed by its route's signal delay, as the delay ledger times it; one left
        /// out keeps the plain signal delays above.
        /// </summary>
        public Dictionary<string, IReadOnlyList<CommsHop>> GameRoutes { get; } = new Dictionary<string, IReadOnlyList<CommsHop>>();

        /// <summary>
        /// The signal delay of each craft from each centre, in seconds, by craft
        /// id and then centre. While the craft on screen is listed here these are
        /// its delays and its routes, in place of the plain figures above, and a
        /// centre left out of its table has no route to it.
        /// </summary>
        public Dictionary<string, Dictionary<string, double>> CraftSeconds { get; } = new Dictionary<string, Dictionary<string, double>>();

        /// <summary>The delay home of the craft on screen, or none where its own table gives the engine's home no route.</summary>
        public double? SecondsHome() =>
            !CraftSeconds.TryGetValue(ActiveNow, out var seconds) ? ActiveSeconds
            : seconds.TryGetValue(Far, out var home) ? home
            : (double?)null;

        /// <summary>A one-hop route whose signal delay is <paramref name="seconds"/>.</summary>
        public static IReadOnlyList<CommsHop> RouteOf(string craft, string centre, double seconds) => new List<CommsHop>
        {
            new CommsHop
            {
                From = craft,
                To = centre == Home ? HomeHopId : centre == Far ? FarHopId : RelayGuid,
                ToIsHome = centre == Home || centre == Far,
                Kind = centre == Home || centre == Far ? CommsHopKind.Home : CommsHopKind.Relay,
                DistanceMeters = seconds * SignalDelay.SpeedOfLightMetersPerSecond / LightFactor,
            },
        };

        /// <summary>The signal delay of a route as the game is set to model it.</summary>
        public static double SecondsOver(IReadOnlyList<CommsHop> route) =>
            SignalDelay.Compute(
                new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 / LightFactor },
                new CommsPath { Hops = new List<CommsHop>(route) },
                "").OneWaySeconds!.Value;

        /// <summary>What the relay could do to leave its orbit, as each look reads it. One with an airspeed is in the air, so its place cannot be carried forward.</summary>
        public CraftCapability? RelayCapability { get; set; }

        public bool RelayExists
        {
            get
            {
                lock (_gate)
                {
                    return _relayExists;
                }
            }
        }

        /// <summary>
        /// The relay burns prograde at <paramref name="ut"/>: where it is becomes
        /// the periapsis of an eccentric orbit, so it is in the same place at that
        /// instant and somewhere else at every later one.
        /// </summary>
        /// <param name="ut">When it burns.</param>
        /// <param name="ecc">The eccentricity the burn leaves it on.</param>
        public void BurnRelay(double ut, double ecc = 0.3)
        {
            lock (_gate)
            {
                var meanMotion = Math.Sqrt(KerbinMu / (RelayRadius * RelayRadius * RelayRadius));
                var angle = _relayStartAngle + (meanMotion * ut);
                _relayOrbit = new OrbitElements(RelayRadius / (1.0 - ecc), ecc, 0.0, 0.0, angle, 0.0, ut, KerbinMu);
            }
        }

        /// <summary>The relay is gone from the game, as the game says: destroyed unless told otherwise, or recovered, or with no word at all as when docked into another craft.</summary>
        /// <param name="crew">What the game's roster says of the relay's crew after the end, for one the player terminated.</param>
        public void DestroyRelay(CraftEnd? how = CraftEnd.Destroyed, CrewAtEnd? crew = null)
        {
            lock (_gate)
            {
                _relayExists = false;
                _relayEnd = how;
                _relayEndCrew = crew;
            }
        }

        /// <summary>
        /// Whether the game's vessel list goes on holding the relay's wreck, which
        /// has no radio and is off the roster. The game does that with the craft
        /// being flown, from its destruction until the scene changes.
        /// </summary>
        public bool RelayWreckListed { get; set; }

        /// <summary>The relay enters the game: launched, undocked, or gone EVA since the last tick.</summary>
        public void LaunchRelay()
        {
            lock (_gate)
            {
                _relayExists = true;
                _relayEnd = null;
                _relayEndCrew = null;
            }
        }

        private CraftEnd? _relayEnd;
        private CrewAtEnd? _relayEndCrew;

        public IReadOnlyList<string> Centres()
        {
            var centres = new List<string> { Home, Far };
            if (RelayIsEngineCentre && RelayExists)
            {
                centres.Add(Relay);
            }
            if (Split)
            {
                centres.Add(Active);
            }
            return centres;
        }

        /// <summary>
        /// Whether the relay is also among the engine's command centres, so word
        /// of other craft is timed to it and what it hears is its own. Implies
        /// <see cref="RelayIsCentre"/>.
        /// </summary>
        public bool RelayIsEngineCentre { get; set; }

        /// <summary>Pairs of a centre and a craft's bare guid that the centre's own route finding finds no path between.</summary>
        public HashSet<(string Centre, string VesselId)> Unroutable { get; } = new HashSet<(string Centre, string VesselId)>();

        /// <summary>Centres with no route to the active craft as the game's own delay reads it: listed on no active-vessel delay row and sent none of the craft's channels.</summary>
        public HashSet<string> NoRouteToActive { get; } = new HashSet<string>();

        /// <summary>Whether the active craft's route ends somewhere other than a ground station.</summary>
        public bool ActiveOffTheGround { get; set; }

        /// <summary>The ground's forecast for each craft, by bare guid, recorded as the silence capture would when it changes.</summary>
        public Dictionary<string, CraftForecast> Forecasts { get; } = new Dictionary<string, CraftForecast>();

        /// <summary>The ground's forecast for a craft it lost at <paramref name="onsetUt"/>, to be declared at <paramref name="deadlineUt"/>.</summary>
        public static CraftForecast Forecast(string vesselId, double onsetUt, double deadlineUt) =>
            new CraftForecast("vessel:" + vesselId, onsetUt, onsetUt, deadlineUt, SilenceDeadlineBasis.PolicyCeiling, null, null);

        /// <summary>The active craft's signal delay from the relay, while the relay is a centre the engine lists.</summary>
        public double ActiveFromRelaySeconds { get; set; } = 5.0;

        /// <summary>
        /// How long the relay's light takes to reach the home centre in a
        /// straight line, in seconds, or null for as long as its radio's route
        /// takes, which makes seeing it and hearing it the same.
        /// </summary>
        public double? RelaySeenFromHomeSeconds { get; set; }

        /// <summary>How long the spent stage's light takes to reach either centre, in seconds.</summary>
        public double DebrisSeenSeconds { get; set; }

        /// <summary>Whether the tracking station can place anything by sight. Without it every craft is known by its radio alone.</summary>
        public bool TracksBySight { get; set; } = true;

        /// <summary>The centres a body hides the relay from: they have no line to it, so it is not in their row.</summary>
        public HashSet<string> RelayHiddenFrom { get; } = new HashSet<string>();

        /// <summary>Once the relay is destroyed, the centres that would now have it in view had it gone on as it was.</summary>
        public HashSet<string> RelayGoneInViewOf { get; } = new HashSet<string>();

        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? Sight()
        {
            if (!TracksBySight)
            {
                return null;
            }
            static IReadOnlyDictionary<string, double> Row(double home, double far) =>
                new Dictionary<string, double> { [Home] = home, [Far] = far };
            return new Dictionary<string, IReadOnlyDictionary<string, double>>
            {
                [Active] = Row(ActiveSeconds, ActiveSeconds),
                [Relay] = RelayRow(centre => !RelayHiddenFrom.Contains(centre)),
                ["vessel:" + DebrisGuid] = Row(DebrisSeenSeconds, DebrisSeenSeconds),
            };
        }

        private IReadOnlyDictionary<string, double> RelayRow(Func<string, bool> inView)
        {
            var row = new Dictionary<string, double>();
            if (inView(Home))
            {
                row[Home] = RelaySeenFromHomeSeconds ?? RelayFromHomeSeconds;
            }
            if (inView(Far))
            {
                row[Far] = RelayFromFarSeconds;
            }
            return row;
        }

        private IReadOnlyDictionary<string, IReadOnlyDictionary<string, double>>? GoneSight()
        {
            if (!TracksBySight)
            {
                return null;
            }
            var gone = new Dictionary<string, IReadOnlyDictionary<string, double>>();
            if (!RelayExists)
            {
                gone[Relay] = RelayRow(centre => RelayGoneInViewOf.Contains(centre));
            }
            return gone;
        }

        /// <summary>Whether the relay is a command centre: crewed, and on the roster.</summary>
        public bool RelayIsCentre { get; set; }

        /// <summary>The relay's roster entry while it is a command centre.</summary>
        public static CommandCentreEntry RelayCentre => new CommandCentreEntry
        {
            Id = Relay, DisplayName = "Relay", Kind = nameof(CommandCentreKind.CrewedVessel), Active = true, DelayQuality = "routed",
        };

        private static CommandCentreEntry Station(string id) => new CommandCentreEntry
        {
            Id = id, DisplayName = id, Kind = nameof(CommandCentreKind.GroundStation), BodyIndex = Kerbin, Active = true, DelayQuality = "routed",
        };

        /// <summary>What the active craft's radio says of its link, or null for a game that reads none.</summary>
        public ContactRadio? Radio { get; set; }

        /// <summary>
        /// What the comms backend says a link between two nodes is worth, by
        /// their node ids, or null for a world whose backend states no
        /// strength. Set before the world starts: it decides whether a backend
        /// is elected at all.
        /// </summary>
        public System.Func<string, string, double?>? LinkStrengths { get; set; }

        /// <summary>The craft the game has active now, which a test can switch.</summary>
        public string ActiveNow { get; set; } = ActiveGuid;

        /// <summary>The craft the one on screen came apart from as the game moved to it, by bare guid, or null where the player chose it.</summary>
        public string? CameApartFrom { get; set; }

        /// <summary>The craft a decoupling makes. Once <see cref="Split"/> is set it is in the game, and the craft it came off stays as an unflown command centre.</summary>
        public const string SplitGuid = "B";

        /// <summary>Whether the active craft has come apart, leaving <see cref="SplitGuid"/> beside it.</summary>
        public bool Split { get; set; }

        /// <summary>Whether the craft left behind by a split still has a link of its own.</summary>
        public bool OldHalfConnected { get; set; } = true;

        /// <summary>The craft <see cref="LaunchNext"/> puts on the pad.</summary>
        public const string NextGuid = "N";

        private bool _nextExists;

        /// <summary>A new craft is launched, a second from every station.</summary>
        public void LaunchNext()
        {
            CraftSeconds[NextGuid] = new Dictionary<string, double> { [Home] = 1.0, [Far] = 1.0 };
            _nextExists = true;
        }

        /// <summary>A spent stage with no radio, in the game from the start.</summary>
        public const string DebrisGuid = "D";

        /// <summary>Whether the spent stage is still in the game.</summary>
        public bool DebrisExists { get; set; } = true;

        /// <summary>How many crew the relay carries.</summary>
        public int RelayCrew { get; set; }

        /// <summary>
        /// Every craft in the game as the snapshot's roster lists it, which is
        /// what the game shows of each right now: the relay's orbit as it
        /// stands, burn included.
        /// </summary>
        /// <summary>Whether the relay is within physics range of the active craft, loaded beside it.</summary>
        public bool RelayInRange { get; set; }

        /// <summary>The signal delay of a direct radio link between the active craft and the home centre, in seconds, or null for none.</summary>
        public double? ActiveLinkedToHomeSeconds { get; set; }

        /// <summary>The signal delay of a direct radio link between the active craft and the relay, in seconds, or null for none.</summary>
        public double? ActiveLinkedToRelaySeconds { get; set; }

        /// <summary>Further command centres that have a direct radio link to the active craft whenever the home centre has one, of the same signal delay.</summary>
        public IReadOnlyList<string> ActiveLinkedAlongsideHome { get; set; } = Array.Empty<string>();

        /// <summary>The game's own target list for the active craft: the relay as it stands this instant, and one body.</summary>
        public Dictionary<string, object?> TargetsSnapshot()
        {
            var entries = new List<object?>
            {
                new Dictionary<string, object?> { ["kind"] = "Body", ["name"] = "Mun", ["bodyIndex"] = 2, ["distance"] = 1.2e7, ["isCurrent"] = false },
            };
            lock (_gate)
            {
                if (_relayExists)
                {
                    var relay = new Dictionary<string, object?>
                    {
                        ["kind"] = "Vessel",
                        ["name"] = "Relay",
                        ["vesselId"] = RelayGuid,
                        ["vesselType"] = "Relay",
                        ["situation"] = "ORBITING",
                        ["distance"] = 2500.0,
                        ["isCurrent"] = true,
                        ["inRange"] = RelayInRange,
                    };
                    // The game reads a craft's orbit as it stands only for one the active craft sees.
                    if (RelayInRange)
                    {
                        relay["sma"] = _relayOrbit.Sma;
                        relay["ecc"] = _relayOrbit.Ecc;
                        relay["epoch"] = _relayOrbit.Epoch;
                    }
                    entries.Add(relay);
                }
            }
            return new Dictionary<string, object?> { ["entries"] = entries };
        }

        /// <summary>Whether the player has left the flight for the space center: no craft is flown and none is named as destroyed.</summary>
        public bool LeftFlight { get; set; }

        /// <summary>Whether the game has destroyed the active craft and still holds it as the active vessel: it is gone from the list and the snapshot names it as destroyed.</summary>
        public bool ActiveDestroyed { get; set; }

        /// <summary>How the game says the destroyed active craft ended, or null where it says nothing. Set before <see cref="ActiveDestroyed"/>.</summary>
        public CraftEnd? ActiveEnd { get; set; }

        /// <summary>Whether the game's vessel list goes on naming the active craft once it is destroyed, so no centre is ever told it is gone.</summary>
        public bool DestroyedStaysListed { get; set; }

        /// <summary>The orbit the active craft flies about Kerbin, or null while it is landed out of sight of both stations.</summary>
        public OrbitElements? ActiveOrbit { get; set; }

        /// <summary>Whether the game is in a scene other than flight, where it lists no craft at all.</summary>
        public bool OutOfFlight { get; set; }

        /// <summary>Whether that scene is an editor, whose vessel list stays unread for as long as it is open.</summary>
        public bool InEditor { get; set; }

        /// <summary>The kerbals outside a craft that are loaded, as the game's capture lists them, or null where the capture has no such list.</summary>
        public IReadOnlyList<object?>? Outside { get; set; }

        /// <summary>The kerbals outside a craft that are not loaded.</summary>
        public IReadOnlyList<object?> OutsideOnRails { get; set; } = new List<object?>();

        /// <summary>A kerbal outside <paramref name="parent"/> as the game's capture lists it.</summary>
        public static object? Kerbal(string id, string? parent, bool near = true) => new Dictionary<string, object?>
        {
            ["kerbalVesselId"] = id, ["parentVesselId"] = parent, ["name"] = id, [VesselViewProvider.EvaNearParentKey] = near,
        };

        public List<object?> RosterSnapshot()
        {
            var roster = new List<object?>();
            if (Split)
            {
                roster.Add(new Dictionary<string, object?> { ["id"] = SplitGuid, ["name"] = "Dock A", ["vesselType"] = "Ship", ["situation"] = "LANDED" });
            }
            if (_nextExists)
            {
                roster.Add(new Dictionary<string, object?> { ["id"] = NextGuid, ["name"] = "Next", ["vesselType"] = "Ship", ["situation"] = "PRELAUNCH" });
            }
            if (!ActiveDestroyed || DestroyedStaysListed)
            {
                roster.Add(new Dictionary<string, object?> { ["id"] = ActiveGuid, ["name"] = "Lander", ["vesselType"] = "Lander", ["situation"] = "LANDED", ["commsConnected"] = ActiveListedLink });
            }
            lock (_gate)
            {
                if (_relayExists)
                {
                    roster.Add(new Dictionary<string, object?>
                    {
                        ["id"] = RelayGuid,
                        ["name"] = "Relay",
                        ["vesselType"] = "Relay",
                        ["situation"] = "ORBITING",
                        ["crewCount"] = RelayCrew,
                        ["commsConnected"] = RelayConnected,
                        ["commsRouteHops"] = RelayRouteHops,
                        ["sma"] = _relayOrbit.Sma,
                        ["ecc"] = _relayOrbit.Ecc,
                        ["epoch"] = _relayOrbit.Epoch,
                    });
                }
            }
            if (DebrisExists)
            {
                roster.Add(new Dictionary<string, object?> { ["id"] = DebrisGuid, ["name"] = "Spent stage", ["vesselType"] = "Debris", ["situation"] = "ORBITING" });
            }
            return roster;
        }

        /// <summary>Whether the game's vessel list is still being filled, as it is for a few seconds after a load: nothing can be read from it.</summary>
        public bool ListNotStanding { get; set; }

        /// <summary>Whether the game has nothing to read at all, as before a scene has loaded: <see cref="Look"/> answers null.</summary>
        public bool NoGame { get; set; }

        /// <summary>Whether the game says its links are still coming up after a load.</summary>
        public bool LinksSettling { get; set; }

        private int _looksTaken;

        /// <summary>How many times the game has been looked at.</summary>
        public int LooksTaken => Volatile.Read(ref _looksTaken);

        public ContactGameLook? Look()
        {
            Interlocked.Increment(ref _looksTaken);
            if (NoGame)
            {
                return null;
            }
            if (ListNotStanding)
            {
                // What the game can still name with no vessel list to read: its ground stations.
                return new ContactGameLook(
                    new List<ContactGameNode>
                    {
                        ContactGameNode.GroundStation(Home, Kerbin, Surface(0.0), null, HomeName),
                        ContactGameNode.GroundStation(Far, Kerbin, Surface(20.0), null),
                    },
                    Bodies,
                    Kerbin,
                    (_, index) => index == Kerbin ? KerbinRadius : 0.0)
                {
                    Roster = new List<CommandCentreEntry> { Station(Home), Station(Far) },
                    VesselsUnread = true,
                    ListStaysUnread = InEditor,
                };
            }
            // A node's radio is its own id where a backend is elected, so the backend can tell the pair it is asked about.
            CommsNodeHandle? Antenna(string id) => LinkStrengths == null ? null : CommsNodeHandle.Of(id);
            var wobble = StationWobbleMeters == 0.0 ? 0.0
                : (System.Threading.Interlocked.Increment(ref _looks) % 2 == 0 ? 1.0 : -1.0) * StationWobbleMeters / KerbinRadius * 180.0 / Math.PI;
            var nodes = new List<ContactGameNode>
            {
                ContactGameNode.GroundStation(Home, Kerbin, Surface(0.0 + wobble), Antenna(Home), HomeName),
                ContactGameNode.GroundStation(Far, Kerbin, Surface(20.0 + wobble), Antenna(Far)),
            };
            if (!ActiveDestroyed)
            {
                nodes.Insert(0, ActiveOrbit is { } orbit
                    ? ContactGameNode.OrbitingCraft(Active, Kerbin, orbit, Antenna(Active), "Lander")
                    : ContactGameNode.LandedCraft(Active, Kerbin, Surface(120.0), Antenna(Active), "Lander"));
            }
            var roster = new List<CommandCentreEntry> { Station(Home), Station(Far) };
            if (Split)
            {
                nodes.Add(ContactGameNode.LandedCraft("vessel:" + SplitGuid, Kerbin, Surface(120.0), Antenna("vessel:" + SplitGuid), "Dock A"));
                roster.Add(new CommandCentreEntry { Id = Active, DisplayName = "Lander", Kind = nameof(CommandCentreKind.CrewedVessel), Active = true, DelayQuality = "routed" });
            }
            lock (_gate)
            {
                if (_relayExists)
                {
                    var relay = ContactGameNode.OrbitingCraft(Relay, Kerbin, _relayOrbit, Antenna(Relay), "Relay");
                    relay.Capability = RelayCapability;
                    if (RelayIsCentre)
                    {
                        relay.Centre = RelayCentre;
                        roster.Add(RelayCentre);
                    }
                    nodes.Insert(0, relay);
                }
            }
            var vessels = new List<string>();
            if (_nextExists)
            {
                nodes.Add(ContactGameNode.LandedCraft("vessel:" + NextGuid, Kerbin, Surface(0.0), Antenna("vessel:" + NextGuid), "Next"));
                vessels.Add(NextGuid);
            }
            if (!ActiveDestroyed || DestroyedStaysListed)
            {
                vessels.Add(ActiveGuid);
            }
            lock (_gate)
            {
                if (_relayExists || RelayWreckListed)
                {
                    vessels.Add(RelayGuid);
                }
            }
            if (DebrisExists)
            {
                vessels.Add(DebrisGuid);
            }
            return new ContactGameLook(nodes, Bodies, Kerbin, (_, index) => index == Kerbin ? KerbinRadius : 0.0)
            {
                Radio = Radio, LinksSettling = LinksSettling, Roster = roster, Sight = Sight(), GoneSight = GoneSight(), Vessels = vessels, Ends = TakeEnds(), Joined = TakeJoined(), EndCrews = TakeEndCrews(),
            };
        }

        private IReadOnlyDictionary<string, CrewAtEnd>? TakeEndCrews()
        {
            lock (_gate)
            {
                if (_relayEndCrew == null)
                {
                    return null;
                }
                var crews = new Dictionary<string, CrewAtEnd> { [RelayGuid] = _relayEndCrew };
                _relayEndCrew = null;
                return crews;
            }
        }

        /// <summary>The craft the relay has just docked with, or null where the game says nothing of one. Said on the next look, once.</summary>
        public string? RelayJoined { get; set; }

        private IReadOnlyDictionary<string, string>? TakeJoined()
        {
            lock (_gate)
            {
                var joined = RelayJoined;
                RelayJoined = null;
                return joined == null ? null : new Dictionary<string, string> { [RelayGuid] = joined };
            }
        }

        private IReadOnlyDictionary<string, CraftEnd>? TakeEnds()
        {
            lock (_gate)
            {
                var ends = new Dictionary<string, CraftEnd>();
                if (_relayEnd != null)
                {
                    ends[RelayGuid] = _relayEnd.Value;
                }
                _relayEnd = null;
                if (ActiveDestroyed && ActiveEnd != null)
                {
                    ends[ActiveGuid] = ActiveEnd.Value;
                    ActiveEnd = null;
                }
                return ends.Count == 0 ? null : ends;
            }
        }

        /// <summary>
        /// How far, in metres, each look places the ground stations from where they
        /// stand, alternately east and west: the error a station read from the live
        /// game carries from one look to the next.
        /// </summary>
        public double StationWobbleMeters { get; set; }

        private int _looks;

        private static RotatingGroundStation Surface(double longitudeDeg) =>
            RotatingGroundStation.FromLatitudeLongitude(0.0, longitudeDeg, 0.0, KerbinSiderealDay, KerbinRadius, 0.0);
    }

    /// <summary>
    /// Registers the production <see cref="ContactPlanSource"/> over a
    /// <see cref="ScriptedContactGame"/>, and writes that game's signal delays
    /// and links into the engine's ledger each tick, as the game's own Uplinks
    /// do in production.
    /// </summary>
    internal sealed class ScriptedContactUplink : ISitrepUplink, IUplinkCapabilityDeclarer
    {
        /// <summary>Elects a comms backend that states strengths, where the scripted game has any to state.</summary>
        public void DeclareCapabilities(Kernel kernel)
        {
            if (_game.LinkStrengths != null)
            {
                CommsElection.RegisterCapability(kernel, _ => new StatedStrengthBackend(_game));
            }
        }

        /// <summary>A backend with nothing to say but what each link is worth, and that a path is worth the least of its links.</summary>
        private sealed class StatedStrengthBackend : ICommsBackend, ICommsPathStrength, ILinkStrengthRestorer
        {
            private readonly ScriptedContactGame _game;
            private readonly TestCommsCoreUplink.FakeCommsBackend _plain = new TestCommsCoreUplink.FakeCommsBackend("scripted-strength", null);

            public StatedStrengthBackend(ScriptedContactGame game) => _game = game;

            public string ProviderId => _plain.ProviderId;

            public IContactLinkStrength? LinkStrength(CommsNodeHandle? from, CommsNodeHandle? to, double ut)
            {
                var stated = from?.As<string>() is string a && to?.As<string>() is string b ? _game.LinkStrengths?.Invoke(a, b) : null;
                return stated == null ? null : new Flat(stated.Value);
            }

            public double Combine(IReadOnlyList<double> hopStrengths) => PathStrengths.Weakest(hopStrengths);

            public IContactLinkStrength? RestoreLinkStrength(string modelId, IReadOnlyDictionary<string, object?> data) =>
                modelId == Flat.Id && data.TryGetValue("strength", out var strength) && strength is double s ? new Flat(s) : null;

            public CommsConnectivity Connectivity() => _plain.Connectivity();

            public CommsSignal Signal() => _plain.Signal();

            public CommsControl ControlState() => _plain.ControlState();

            public CommsPath Path(object? vessel) => new CommsPath();

            public CommsNetwork Network(object? vessel) => _plain.Network(vessel);

            public IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to) => null;

            public bool? StillCarriesTo(object? vessel, string nodeId) => null;

            public ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to) => CommsReachModels.Unknown;

            public ICommsDegradeModel DegradeModel() => CommsDegradeModels.Unknown;

            public CommsNodeHandle? ControlPathTerminus(object? vessel) => null;

            public ICommsOcclusionModel OcclusionModel() => CommsOcclusionModels.Unknown;

            private sealed class Flat : IPersistableLinkStrength
            {
                public const string Id = "scripted.flat.v1";

                private readonly double _strength;

                public Flat(double strength) => _strength = strength;

                public string ModelId => Id;

                public Dictionary<string, object?> Describe() => new Dictionary<string, object?> { ["strength"] = _strength };

                public ContactHopFacts FactsAt(double ut, double separationMeters) =>
                    new ContactHopFacts(_strength, SignalQuantity.RangeFraction, new Dictionary<string, object?> { ["scripted"] = new Dictionary<string, object?> { ["worth"] = _strength } });
            }
        }

        /// <summary>A delayed command whose subject is the relay's own node.</summary>
        public const string RelayCommand = "reckoned.relay";

        private const string RelayStateTopic = "fleet." + ScriptedContactGame.RelayGuid + ".state";

        /// <summary>A telemetry topic of the active craft: Delayed, recordable, and read off the game's <see cref="ScriptedContactGame.ActiveValue"/>.</summary>
        public const string ActiveTelemetryTopic = "reckoned.active.value";

        /// <summary>The snapshot key that says whether a craft that is not on screen has a link; without it the link report is the active craft's.</summary>
        public const string CraftLinkKey = "craftLinked";

        /// <summary>An event a craft says of itself over its own link, as a lost craft reports its end.</summary>
        public const string CraftReportTopic = "reckoned.craft.report";

        private IChannelPublisher? _craftReport;

        /// <summary>Publishes <paramref name="payload"/> as said by the relay at <paramref name="ut"/>.</summary>
        public void RelaySays(object payload, double ut) => ((ICraftSaidPublisher)_craftReport!).PublishSaidBy(ScriptedContactGame.RelayGuid, payload, ut);

        /// <summary>A control-channel write, a throttle, whose subject here is the relay.</summary>
        public const string ThrottleCommand = "vessel.control.setThrottle";

        /// <summary>A switch on a control channel, the lights, whose subject here is the relay.</summary>
        public const string LightsCommand = "vessel.control.setLights";

        /// <summary>A delayed command whose subject is whichever craft is active.</summary>
        public const string ActiveCommand = "reckoned.active";

        private int _activeHandled;

        /// <summary>How many times the active craft's command has run.</summary>
        public int ActiveHandledCount => Volatile.Read(ref _activeHandled);

        /// <summary>The fly-by-wire axes, a continuous input, whose subject here is the active craft.</summary>
        public const string AxesCommand = "vessel.control.setAxes";

        private int _lit;
        private int _steered;
        private readonly ScriptedContactGame _game;
        private readonly ChannelEngine _engine;
        private readonly ContactPlanSource _source;

        public ContactPlanSource Source => _source;
        private readonly DeliveryInputs _inputs = new DeliveryInputs();
        private int _throttled;
        private readonly ConcurrentDictionary<(string Centre, string VesselId), CraftState> _heard =
            new ConcurrentDictionary<(string, string), CraftState>();
        private float _wall;
        private int _handled;
        private readonly ConcurrentDictionary<(string Centre, string VesselId), CraftReach> _reach =
            new ConcurrentDictionary<(string Centre, string VesselId), CraftReach>();

        private bool _listening;

        /// <summary>Seconds of wall time each tick adds to the clock the looks are paced by.</summary>
        public float WallPerTick { get; set; } = 10f;

        /// <summary>What each centre knows of where each craft is, as the capability answers it.</summary>
        public ICraftKnowledge Knowledge => _source.Knowledge;

        public CraftEdges Edges => _source.Edges;

        private readonly Dictionary<string, CraftForecast> _forecastsSaid = new Dictionary<string, CraftForecast>();

        public ScriptedContactUplink(ScriptedContactGame game, ChannelEngine engine)
        {
            _game = game;
            _engine = engine;
            // Every look is ten seconds of wall time after the last unless a test slows the clock, so no tick is skipped for pacing.
            _source = new ContactPlanSource(game, () => _wall += WallPerTick, planInline: true);
            _inputs.SetLightFactor(ScriptedContactGame.LightFactor);
            engine.SetDeliveryInputs(_inputs);
            var channels = ContactPlanSource.Channels();
            channels.Add(new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                // The active craft's link report, as the comms Uplink declares it: Delayed, and exempt from the freeze by its topic.
                Topic = ChannelEngine.ConnectivityMetaTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            channels.Add(new ChannelDeclaration
            {
                Kind = SampleKind.Discrete,
                Topic = SystemViewProvider.ActiveVesselTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.TrueNow,
            });
            channels.Add(new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Topic = ActiveTelemetryTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 100000, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
            });
            channels.Add(new ChannelDeclaration
            {
                Kind = SampleKind.Event,
                Topic = CraftReportTopic,
                Delivery = Delivery.ReliableOrdered,
                Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            channels.Add(new ChannelDeclaration
            { Kind = SampleKind.Continuous,
                Topic = RelayStateTopic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
            });
            Manifest = new UplinkManifest
            {
                Id = "reckoned-vantage-test",
                Version = "1.0.0",
                Channels = channels,
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = RelayCommand, Delay = DelayRole.Delayed, Subject = RelayStateTopic },
                    new CommandDeclaration { Command = ThrottleCommand, Delay = DelayRole.Delayed, Subject = RelayStateTopic },
                    new CommandDeclaration { Command = LightsCommand, Delay = DelayRole.Delayed, Subject = RelayStateTopic },
                    new CommandDeclaration { Command = ActiveCommand, Delay = DelayRole.Delayed, Subject = ChannelEngine.ConnectivityMetaTopic },
                    // The axes fly the ACTIVE craft, which reaches the ground through the relay.
                    new CommandDeclaration { Command = AxesCommand, Delay = DelayRole.Delayed, Subject = ChannelEngine.ConnectivityMetaTopic },
                    new CommandDeclaration { Command = ContactPlanSource.DismissCommand },
                },
            };
        }

        public UplinkManifest Manifest { get; }

        /// <summary>The contact plan's census fragment: plan rounds and the count per replan reason.</summary>
        public string Census => _source.CensusDescribe();

        /// <summary>What store-and-forward reads of the live game here.</summary>
        public DeliveryInputs Inputs => _inputs;

        /// <summary>How many times the relay's command has run aboard it.</summary>
        public int HandledCount => Volatile.Read(ref _handled);

        /// <summary>How many throttle writes have run aboard the relay.</summary>
        public int ThrottledCount => Volatile.Read(ref _throttled);

        /// <summary>How many times the lights have been switched aboard the relay.</summary>
        public int LitCount => Volatile.Read(ref _lit);

        /// <summary>How many axis writes have run aboard the active craft.</summary>
        public int SteeredCount => Volatile.Read(ref _steered);

        /// <summary>The newest state of a craft that has reached <paramref name="centre"/>, or null when it has heard nothing of it.</summary>
        public CraftState? Heard(string centre, string vesselId) =>
            _heard.TryGetValue((centre, vesselId), out var state) ? state : null;

        /// <summary>The newest word of who can hear the craft to have reached the centre, or null when none has.</summary>
        public CraftReach? Reach(string centre, string vesselId) =>
            _reach.TryGetValue((centre, vesselId), out var reach) ? reach : null;

        /// <summary>The home centre's judgement of the craft as it stands.</summary>
        public HomeVerdict? HomeVerdict(string vesselId) => _source.HomeVerdictOf(CraftStateRecorder.VesselPrefix + vesselId);

        /// <summary>What the home centre knows of the craft as of its latest judgement.</summary>
        public HomeCraftView? HomeView(string vesselId) => _source.HomeViewOf(vesselId);

        /// <summary>The ground's forecast for the craft as it has reached the centre.</summary>
        public CraftForecast? ForecastHeardAt(string centre, string vesselId) => _source.ForecastHeardAt(centre, CraftStateRecorder.VesselPrefix + vesselId);

        /// <summary>The home centre's judgement of the craft as it has reached the centre.</summary>
        public HomeVerdict? VerdictHeardAt(string centre, string vesselId) => _source.VerdictHeardAt(centre, CraftStateRecorder.VesselPrefix + vesselId);

        /// <summary>What the home centre knows of contact with the craft from every centre whose word has reached it.</summary>
        public CentreContact? HomeContact(string vesselId) => _source.HomeContact(CraftStateRecorder.VesselPrefix + vesselId);

        public UplinkHealth Health() => _source.Health();

        public void Register(IUplinkHost host)
        {
            // Before the plan's own sources, as the delay Uplinks are registered
            // before the contact plan's in the game: what is recorded on a tick
            // is sent under that tick's light-times.
            host.AddSampledSource(snapshot => new Ledger(_game, snapshot?.Ut ?? 0.0), captured => Apply((Ledger)captured!));
            _source.Register(host);
            host.AddChannelSource(RelayStateTopic, _ => null);
            host.AddChannelSource(SystemViewProvider.ActiveVesselTopic, SystemViewProvider.BuildActiveVessel);
            _craftReport = host.Publisher(CraftReportTopic);
            host.AddChannelSource(ActiveTelemetryTopic, snapshot => snapshot != null && snapshot.Values.TryGetValue("activeValue", out var value) ? value : null);
            host.AddChannelSource(
                ChannelEngine.ConnectivityMetaTopic,
                snapshot => new CommsLink { Connected = snapshot != null && snapshot.Values.TryGetValue(CraftLinkKey, out var linked) ? linked as bool? : _game.ActiveConnected });
            host.AddCommandHandler<string, string>(RelayCommand, args =>
            {
                Interlocked.Increment(ref _handled);
                return "done:" + args;
            });
            host.AddCommandHandler<Dictionary<string, object?>, string>(ThrottleCommand, _ =>
            {
                Interlocked.Increment(ref _throttled);
                return "throttled";
            });
            host.AddCommandHandler<string, string>(ActiveCommand, args =>
            {
                Interlocked.Increment(ref _activeHandled);
                return "active:" + args;
            });
            // Bound to the args type the game's six switches share, as the vessel Uplink binds it.
            host.AddCommandHandler<SetEnabledArgs, string>(LightsCommand, _ =>
            {
                Interlocked.Increment(ref _lit);
                return "lit";
            });
            host.AddCommandHandler<Dictionary<string, object?>, string>(AxesCommand, _ =>
            {
                Interlocked.Increment(ref _steered);
                return "steered";
            });
            host.SetSignalDelaySource(_ => new CommsDelay
            {
                // A craft with no path measures no light-time at all, as the live read does.
                OneWaySeconds = _game.ActivePathMeasured && (_game.ActiveConnected || !_game.DarkMeasuresNoDelay) ? _game.SecondsHome() : (double?)null,
                Source = CommsDelaySource.SignalDelay,
            });
            host.SetPathBreakSource((_, ut) =>
            {
                var at = _game.TakeBreak();
                // The active craft's break names both of its nodes, as the game's own watcher does.
                return at == null
                    ? null
                    : new[]
                    {
                        new PathBreak(ChannelEngine.NodeId, ut, at.Value),
                        new PathBreak(ChannelEngine.FleetNodePrefix + ScriptedContactGame.ActiveGuid, ut, at.Value),
                    };
            });
            host.SetConnectivitySource(_ => _game.ActiveConnected);
        }

        /// <summary>Courier thread: the game's signal delays and links, as its delay Uplinks would write them.</summary>
        private void Apply(Ledger ledger)
        {
            if (!_listening)
            {
                _listening = true;
                foreach (var centre in new[] { ScriptedContactGame.Home, ScriptedContactGame.Far })
                {
                    foreach (var vesselId in new[] { ScriptedContactGame.ActiveGuid, ScriptedContactGame.RelayGuid })
                    {
                        _engine.HearCraftState(vesselId, centre, state => _heard[(centre, vesselId)] = state);
                        _engine.HearCraftReach(vesselId, centre, reach => _reach[(centre, vesselId)] = reach);
                    }
                }
            }
            _engine.SetVesselDelay(ScriptedContactGame.ActiveGuid, ledger.ActiveSeconds);
            if (ledger.ReportsActiveLink)
            {
                _engine.SetVesselConnectivity(ScriptedContactGame.ActiveGuid, ledger.Split ? ledger.OldHalfConnected : ledger.ActiveConnected);
            }
            /*
             * Every active centre gets its own rows, as the authority pass writes them.
             * The engine's home is the far station (ordinal order picks it, with no
             * claimant), so the home station is one more centre and reads nothing it
             * is not given.
             */
            var activeRows = new Dictionary<string, double>
            {
                [ScriptedContactGame.Home] = ledger.ActiveSeconds,
                [ScriptedContactGame.Far] = ledger.ActiveSeconds,
            };
            foreach (var route in ledger.GameRoutes)
            {
                activeRows[route.Key] = ScriptedContactGame.SecondsOver(route.Value);
            }
            foreach (var centre in ledger.NoRouteToActive)
            {
                activeRows.Remove(centre);
            }
            if (ledger.CraftSeconds.TryGetValue(ledger.ActiveNow, out var onScreen))
            {
                activeRows = onScreen;
            }
            if (!ledger.ActiveHasRows)
            {
                activeRows = new Dictionary<string, double>();
            }
            _engine.SetActiveVesselDelays(activeRows);
            _engine.SetActivePlacedRoutes(ledger.GameRoutes.ToDictionary(
                row => row.Key,
                row => new PlacedRoute(row.Value, row.Value.Select(_ => new HopEnds(null, null)).ToList(), ledger.Ut)));
            _engine.SetActiveVesselRoutes(ledger.GameRoutes);
            _engine.SetCraftRoutes(ledger.CraftSeconds.Where(craft => craft.Key != ledger.ActiveNow).ToDictionary(
                craft => craft.Key,
                craft => (IReadOnlyDictionary<string, PlacedRoute>)craft.Value.Where(row => row.Value > 0.0).ToDictionary(
                    row => row.Key,
                    row => new PlacedRoute(ScriptedContactGame.RouteOf(craft.Key, row.Key, row.Value), new[] { new HopEnds(null, null) }, ledger.Ut))));
            if (ledger.Split)
            {
                _engine.SetVesselDelay(ScriptedContactGame.SplitGuid, ledger.ActiveSeconds);
                _engine.SetVesselConnectivity(ScriptedContactGame.SplitGuid, ledger.ActiveConnected);
            }
            var rows = new List<(string, string, double)>
            {
                (ScriptedContactGame.Home, ScriptedContactGame.ActiveGuid, ledger.ActiveSeconds),
                (ScriptedContactGame.Far, ScriptedContactGame.ActiveGuid, ledger.ActiveSeconds),
            };
            // A craft that is gone is no longer measured, so its rows stop being written.
            if (ledger.RelayExists)
            {
                _engine.SetVesselDelay(ScriptedContactGame.RelayGuid, ledger.RelayFromHomeSeconds);
                _engine.SetVesselConnectivity(ScriptedContactGame.RelayGuid, ledger.RelayConnected);
                rows.Add((ScriptedContactGame.Home, ScriptedContactGame.RelayGuid, ledger.RelayFromHomeSeconds));
                if (ledger.FarRoutedToRelay)
                {
                    rows.Add((ScriptedContactGame.Far, ScriptedContactGame.RelayGuid, ledger.RelayFromFarSeconds));
                }
                if (ledger.RelayIsEngineCentre)
                {
                    rows.Add((ScriptedContactGame.Relay, ScriptedContactGame.ActiveGuid, ledger.ActiveFromRelaySeconds));
                }
            }
            if (!ledger.RelayExists && ledger.RelayWreckListed)
            {
                _engine.SetVesselConnectivity(ScriptedContactGame.RelayGuid, ledger.RelayConnected);
            }
            foreach (var craft in ledger.CraftSeconds)
            {
                rows.RemoveAll(row => row.Item2 == craft.Key);
                rows.AddRange(craft.Value.Select(row => (row.Key, craft.Key, row.Value)));
                if (craft.Value.TryGetValue(ScriptedContactGame.Far, out var fromHome))
                {
                    _engine.SetVesselDelay(craft.Key, fromHome);
                }
                // A seat aboard always reads its own craft, which says nothing of a link.
                _engine.SetVesselConnectivity(craft.Key, craft.Value.Keys.Any(centre => centre != "vessel:" + craft.Key));
            }
            _engine.SetAuthorityDelays(rows);
            var unroutable = new Dictionary<string, List<string>>();
            void NoRoute(string centre, string vesselId)
            {
                if (!unroutable.TryGetValue(centre, out var nodes))
                {
                    nodes = new List<string>();
                    unroutable[centre] = nodes;
                }
                nodes.Add(ChannelEngine.FleetNodePrefix + vesselId);
            }
            if (ledger.RelayExists && !ledger.FarRoutedToRelay)
            {
                NoRoute(ScriptedContactGame.Far, ScriptedContactGame.RelayGuid);
            }
            foreach (var centre in ledger.NoRouteToActive)
            {
                if (!unroutable.TryGetValue(centre, out var silent))
                {
                    silent = new List<string>();
                    unroutable[centre] = silent;
                }
                silent.Add(ChannelEngine.NodeId);
            }
            foreach (var (centre, vesselId) in ledger.Unroutable)
            {
                NoRoute(centre, vesselId);
            }
            _engine.SetUnroutable(unroutable.ToDictionary(r => r.Key, r => (IReadOnlyCollection<string>)r.Value));
            var offTheGround = new List<string>();
            if (ledger.RelayExists && ledger.RelayOffTheGround)
            {
                offTheGround.Add(ScriptedContactGame.RelayGuid);
            }
            if (ledger.ActiveOffTheGround)
            {
                offTheGround.Add(ScriptedContactGame.ActiveGuid);
            }
            _engine.SetOffTheGround(offTheGround);
            if (ledger.RelayIsEngineCentre)
            {
                var home = new Dictionary<string, double> { [ScriptedContactGame.Home] = 0.0, [ScriptedContactGame.Far] = 0.0 };
                if (ledger.RelayConnected)
                {
                    home[ScriptedContactGame.Relay] = ledger.RelayFromFarSeconds;
                }
                _engine.SetHomeCommandDelays(home);
            }
            foreach (var forecast in ledger.Forecasts)
            {
                if (!_forecastsSaid.TryGetValue(forecast.Key, out var said) || !ReferenceEquals(said, forecast.Value))
                {
                    _forecastsSaid[forecast.Key] = forecast.Value;
                    _engine.RecordCraftForecast(forecast.Key, forecast.Value, forecast.Value.CapturedUt);
                }
            }

            // The live links, for whether light that was sent lands and for a
            // relay's own link: the relay to each centre while it has one.
            var links = new List<(string, string, double)>();
            if (ledger.ActiveLinkedToHomeSeconds != null)
            {
                links.Add((ScriptedContactGame.Home, ScriptedContactGame.Active, ledger.ActiveLinkedToHomeSeconds.Value));
                links.AddRange(ledger.ActiveLinkedAlongsideHome.Select(centre => (centre, ScriptedContactGame.Active, ledger.ActiveLinkedToHomeSeconds.Value)));
            }
            if (ledger.RelayExists && ledger.ActiveLinkedToRelaySeconds != null)
            {
                links.Add((ScriptedContactGame.Active, ScriptedContactGame.Relay, ledger.ActiveLinkedToRelaySeconds.Value));
            }
            if (ledger.RelayExists && ledger.RelayConnected)
            {
                links.Add((ScriptedContactGame.Home, ScriptedContactGame.Relay, ledger.RelayFromHomeSeconds));
                if (ledger.FarLinkedToRelay)
                {
                    links.Add((ScriptedContactGame.Far, ScriptedContactGame.Relay, ledger.RelayFromFarSeconds));
                }
            }
            _inputs.SetLinks(new LiveLinkGraph(links));
        }

        private sealed class Ledger
        {
            public bool Split { get; }
            public bool OldHalfConnected { get; private set; }

            public Ledger(ScriptedContactGame game, double ut)
            {
                Ut = ut;
                ActiveSeconds = game.ActiveSeconds;
                ActiveConnected = game.ActiveConnected;
                RelayExists = game.RelayExists;
                RelayConnected = game.RelayConnected;
                RelayWreckListed = game.RelayWreckListed;
                ReportsActiveLink = game.ReportsActiveLink;
                ActiveHasRows = game.ActivePathMeasured || !game.UnmeasuredLeavesNoRows;
                RelayFromHomeSeconds = game.RelayFromHomeSeconds;
                RelayFromFarSeconds = game.RelayFromFarSeconds;
                FarLinkedToRelay = game.FarLinkedToRelay;
                ActiveLinkedToRelaySeconds = game.ActiveLinkedToRelaySeconds;
                ActiveLinkedToHomeSeconds = game.ActiveLinkedToHomeSeconds;
                ActiveLinkedAlongsideHome = game.ActiveLinkedAlongsideHome;
                FarRoutedToRelay = game.FarRoutedToRelay;
                RelayOffTheGround = game.RelayOffTheGround;
                RelayIsEngineCentre = game.RelayIsEngineCentre;
                Unroutable = new List<(string, string)>(game.Unroutable);
                NoRouteToActive = new List<string>(game.NoRouteToActive);
                ActiveOffTheGround = game.ActiveOffTheGround;
                ActiveFromRelaySeconds = game.ActiveFromRelaySeconds;
                Forecasts = new Dictionary<string, CraftForecast>(game.Forecasts);
                GameRoutes = new Dictionary<string, IReadOnlyList<CommsHop>>(game.GameRoutes);
                CraftSeconds = game.CraftSeconds.ToDictionary(craft => craft.Key, craft => new Dictionary<string, double>(craft.Value));
                ActiveNow = game.ActiveNow;
                Split = game.Split;
                OldHalfConnected = game.OldHalfConnected;
                if (!CraftSeconds.TryGetValue(ActiveNow, out var seconds))
                {
                    return;
                }
                foreach (var row in seconds)
                {
                    // A seat aboard the craft crosses no route to read it.
                    if (row.Value > 0.0)
                    {
                        GameRoutes[row.Key] = ScriptedContactGame.RouteOf(ActiveNow, row.Key, row.Value);
                    }
                }
            }

            public Dictionary<string, Dictionary<string, double>> CraftSeconds { get; }

            /// <summary>When the game was read.</summary>
            public double Ut { get; }

            public string ActiveNow { get; }

            public Dictionary<string, IReadOnlyList<CommsHop>> GameRoutes { get; }

            public bool FarRoutedToRelay { get; }

            public bool RelayOffTheGround { get; }

            public bool RelayIsEngineCentre { get; }

            public List<(string Centre, string VesselId)> Unroutable { get; }

            public List<string> NoRouteToActive { get; }

            public bool ActiveOffTheGround { get; }

            public double ActiveFromRelaySeconds { get; }

            public Dictionary<string, CraftForecast> Forecasts { get; }

            public double ActiveSeconds { get; }

            public bool ActiveConnected { get; }

            public bool RelayExists { get; }

            public bool RelayConnected { get; }

            public bool RelayWreckListed { get; }

            public bool ReportsActiveLink { get; }

            public bool ActiveHasRows { get; }

            public double RelayFromHomeSeconds { get; }

            public double RelayFromFarSeconds { get; }

            public bool FarLinkedToRelay { get; }

            public double? ActiveLinkedToRelaySeconds { get; }

            public double? ActiveLinkedToHomeSeconds { get; }

            public IReadOnlyList<string> ActiveLinkedAlongsideHome { get; }
        }
    }

    /// <summary>What one command centre's screen holds: the last payload it received on each topic, as the bytes that crossed the socket.</summary>
    internal sealed class CentreView
    {
        private readonly Dictionary<string, string> _latest = new Dictionary<string, string>(StringComparer.Ordinal);

        public string? Contacts => _latest.TryGetValue(ContactPlanSource.ContactsTopic, out var payload) ? payload : null;

        public string? Routes => _latest.TryGetValue(ContactPlanSource.RouteTopic, out var payload) ? payload : null;

        public string? Vessels => Latest(SystemViewProvider.CatalogTopic);

        /// <summary>One craft's entry in the roster this centre holds, or null when the roster does not list it.</summary>
        public JsonElement? Vessel(string vesselId)
        {
            if (Vessels == null)
            {
                return null;
            }
            using var doc = JsonDocument.Parse(Vessels);
            foreach (var entry in doc.RootElement.GetProperty("entries").EnumerateArray())
            {
                if (entry.GetProperty("vesselId").GetString() == vesselId)
                {
                    return entry.Clone();
                }
            }
            return null;
        }

        public string? Path => Latest(ContactPlanSource.PathTopic);

        public string? Network => Latest(ContactPlanSource.NetworkTopic);

        public string? CommandCentre => Latest(ContactPlanSource.CommandCentreTopic);

        /// <summary>The last payload received on <paramref name="topic"/>, or null when none has been.</summary>
        public string? Latest(string topic) => _latest.TryGetValue(topic, out var payload) ? payload : null;

        /// <summary>When the last frame on each topic was valid and when it was delivered.</summary>
        public Dictionary<string, (double ValidAt, double DeliveredAt)> Stamps { get; } = new Dictionary<string, (double, double)>(StringComparer.Ordinal);

        /// <summary>How many contact plans this centre has been sent.</summary>
        public int ContactsFrames { get; private set; }

        /// <summary>When the last contact plan this centre was sent was made, and when it arrived.</summary>
        public (double ValidAt, double DeliveredAt, string Vantage)? ContactsMeta { get; private set; }

        /// <summary>Every frame of the active craft's telemetry topic this screen has received, in order.</summary>
        public List<(double Value, double ValidAt, double DeliveredAt, Staleness Staleness, double? GapSinceUt)> Telemetry { get; } =
            new List<(double, double, double, Staleness, double?)>();

        /// <summary>Every statement of which craft is being flown this screen has received, in order.</summary>
        public List<(string VesselId, double DeliveredAt)> Flown { get; } = new List<(string, double)>();

        /// <summary>When each withdrawal of the active craft's telemetry topic arrived at this screen.</summary>
        public List<double> TelemetryWithdrawals { get; } = new List<double>();

        /// <summary>Every report of the active craft's link this screen has received, in order: whether it said connected, when it was true and when it arrived.</summary>
        public List<(bool Connected, double ValidAt, double DeliveredAt, Staleness Staleness)> LinkReports { get; } =
            new List<(bool, double, double, Staleness)>();

        /// <summary>The topics this screen has been sent at least one frame of as a recording, which is how a held span arrives.</summary>
        public HashSet<string> RecordedTopics { get; } = new HashSet<string>(StringComparer.Ordinal);

        /// <summary>The strength of every <c>comms.signal</c> frame this screen has received, in order.</summary>
        public List<double> SignalStrengths { get; } = new List<double>();

        /// <summary>The one-way figure of every <c>comms.delay</c> frame this screen has received, in order, null where it reported no path.</summary>
        public List<(double? OneWaySeconds, double ValidAt)> Delays { get; } = new List<(double?, double)>();

        public void Received(string topic, string payload, double validAt, double deliveredAt, string vantage)
        {
            _latest[topic] = payload;
            if (topic == ContactPlanSource.DelayTopic)
            {
                using var delay = JsonDocument.Parse(payload);
                var seconds = delay.RootElement.GetProperty("oneWaySeconds");
                Delays.Add((seconds.ValueKind == JsonValueKind.Number ? seconds.GetDouble() : (double?)null, validAt));
            }
            if (topic == ContactPlanSource.SignalTopic)
            {
                using var signal = JsonDocument.Parse(payload);
                SignalStrengths.Add(signal.RootElement.GetProperty("strength").GetDouble());
            }
            Stamps[topic] = (validAt, deliveredAt);
            if (topic == ContactPlanSource.ContactsTopic)
            {
                ContactsFrames++;
                ContactsMeta = (validAt, deliveredAt, vantage);
            }
        }

        /// <summary>Whether the contact plan this centre holds marks the pair as low confidence, or null when it has no such pair.</summary>
        public bool? LowConfidence(string a, string b)
        {
            if (Contacts == null)
            {
                return null;
            }
            using var doc = JsonDocument.Parse(Contacts);
            foreach (var pair in doc.RootElement.GetProperty("pairs").EnumerateArray())
            {
                var pa = pair.GetProperty("a").GetString();
                var pb = pair.GetProperty("b").GetString();
                if ((pa == a && pb == b) || (pa == b && pb == a))
                {
                    return pair.GetProperty("lowConfidence").GetBoolean();
                }
            }
            return null;
        }

        /// <summary>Whether the contact plan this centre holds has a pair between the two nodes.</summary>
        public bool PlansPair(string a, string b) => PairWindows(a, b) != null;

        /// <summary>Whether the contact plan this centre holds says the two nodes are in contact at <paramref name="ut"/>.</summary>
        public bool PlansContactAt(string a, string b, double ut)
        {
            var windows = PairWindows(a, b);
            if (windows == null)
            {
                return false;
            }
            foreach (var window in windows.Value.EnumerateArray())
            {
                var opens = window.TryGetProperty("openUt", out var open) && open.ValueKind == JsonValueKind.Number ? open.GetDouble() : double.NegativeInfinity;
                var closes = window.TryGetProperty("closeUt", out var close) && close.ValueKind == JsonValueKind.Number ? close.GetDouble() : double.PositiveInfinity;
                if (opens <= ut && ut < closes)
                {
                    return true;
                }
            }
            return false;
        }

        private JsonElement? PairWindows(string a, string b)
        {
            if (Contacts == null)
            {
                return null;
            }
            using var doc = JsonDocument.Parse(Contacts);
            foreach (var pair in doc.RootElement.GetProperty("pairs").EnumerateArray())
            {
                var pa = pair.GetProperty("a").GetString();
                var pb = pair.GetProperty("b").GetString();
                if ((pa == a && pb == b) || (pa == b && pb == a))
                {
                    return pair.GetProperty("windows").Clone();
                }
            }
            return null;
        }
    }

    /// <summary>
    /// One real engine over one <see cref="ScriptedContactGame"/>, with a
    /// socket open at each of the two command centres.
    /// </summary>
    internal sealed class ReckonedVantageWorld : IAsyncDisposable
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;

        private bool _watchTelemetry;
        private TestClient _home = null!;
        private TestClient _far = null!;

        private ReckonedVantageWorld(ChannelEngine engine, ScriptedContactGame game, ScriptedContactUplink uplink)
        {
            Engine = engine;
            Game = game;
            Uplink = uplink;
        }

        public ChannelEngine Engine { get; }

        public ScriptedContactGame Game { get; }

        public ScriptedContactUplink Uplink { get; }

        /// <summary>What the home centre's screen holds as of the last <see cref="SettleAsync"/>.</summary>
        public CentreView Home { get; } = new CentreView();

        /// <summary>What the far centre's screen holds as of the last <see cref="SettleAsync"/>.</summary>
        public CentreView Far { get; } = new CentreView();

        /// <param name="watchTelemetry">Whether each screen also takes the active craft's telemetry topic and its link report, which a test about what arrives when has to see.</param>
        /// <param name="seatAboardActive">Whether the active craft is also a seat a session may stand aboard, as a pilot's screen does.</param>
        /// <param name="commandsOnMainThread">Whether commands and dish turns are handed to a main thread the test pumps, as the game's are.</param>
        /// <param name="backend">The comms backend to elect, or null for the script's own choice.</param>
        /// <param name="beforeStart">Sets the engine up further before it starts.</param>
        /// <param name="mainThreadTimeoutSeconds">How long the Courier waits for the main thread to take up what it was handed.</param>
        public static async Task<ReckonedVantageWorld> StartAsync(
            ScriptedContactGame? scripted = null,
            bool watchTelemetry = false,
            bool seatAboardActive = false,
            bool commandsOnMainThread = false,
            Func<ICommsBackend>? backend = null,
            Action<ChannelEngine>? beforeStart = null,
            double mainThreadTimeoutSeconds = 4.0)
        {
            var engine = new ChannelEngine(
                "ws://127.0.0.1:0", networkDelaySeconds: 0, executeCommandsOnMainThread: commandsOnMainThread, mainThreadCommandTimeoutSeconds: mainThreadTimeoutSeconds);
            var wall = 0.0;
            engine.SetReleaseClockForTests(() => wall += 0.05);
            var game = scripted ?? new ScriptedContactGame();
            engine.RegisterCommandCentreSource(new Grounds(ScriptedContactGame.Home, ScriptedContactGame.Far));
            engine.RegisterCommandCentreSource(new CrewedRelay(game));
            if (seatAboardActive)
            {
                engine.RegisterCommandCentreSeatSource(new ActiveSeat());
            }
            var uplink = new ScriptedContactUplink(game, engine);
            if (backend != null)
            {
                CommsElection.RegisterCapability(engine.Kernel, _ => backend());
                engine.ResolveCapabilities();
            }
            if (backend == null && game.LinkStrengths != null)
            {
                // Only where the script elects a backend: every other world runs with none, as it always has.
                uplink.DeclareCapabilities(engine.Kernel);
                engine.ResolveCapabilities();
            }
            engine.RegisterUplink(uplink);
            beforeStart?.Invoke(engine);
            engine.Start();
            var world = new ReckonedVantageWorld(engine, game, uplink) { _watchTelemetry = watchTelemetry };
            world.Tick(0.0);
            world._home = await world.ConnectAtAsync(ScriptedContactGame.Home);
            world._far = await world.ConnectAtAsync(ScriptedContactGame.Far);
            return world;
        }

        /// <summary>
        /// The active craft as the game's snapshot holds it. While the vessel list cannot be read
        /// the game names the craft of a flight scene, and nothing is read of the craft itself.
        /// </summary>
        private void AddTheActiveCraft(Dictionary<string, object?> values)
        {
            if (Game.ListNotStanding)
            {
                if (!Game.InEditor)
                {
                    values["activeVessel"] = NamedActiveCraft();
                }
                return;
            }
            if (Game.LeftFlight)
            {
                values["scene"] = "SPACECENTER";
                return;
            }
            if (Game.ActiveDestroyed && Game.ActiveNow == ScriptedContactGame.ActiveGuid)
            {
                values[VesselViewProvider.DestroyedActiveVesselKey] = Game.ActiveNow;
                return;
            }
            values["vessel"] = new Dictionary<string, object?>
            {
                ["identity"] = new Dictionary<string, object?> { ["id"] = Game.ActiveNow },
            };
            values["activeVessel"] = NamedActiveCraft();
        }

        private Dictionary<string, object?> NamedActiveCraft()
        {
            var named = new Dictionary<string, object?> { ["vesselId"] = Game.ActiveNow, ["name"] = Game.ActiveNow };
            if (Game.CameApartFrom != null)
            {
                named[SystemViewProvider.CameApartFromKey] = Game.CameApartFrom;
            }
            return named;
        }

        /// <param name="waited">False hands the tick over as the game does, without waiting for it, and then waits until the Courier has finished every tick it holds.</param>
        public void Tick(double ut, bool waited = true)
        {
            var values = new Dictionary<string, object?>
            {
                ["targetAvailable"] = Game.TargetsSnapshot(),
                ["activeValue"] = Game.ActiveValue,
            };
            AddTheActiveCraft(values);
            if (!Game.OutOfFlight && !Game.ListNotStanding)
            {
                values["vessels"] = Game.RosterSnapshot();
            }
            if (Game.Outside != null)
            {
                values["evaCrew"] = new List<object?>(Game.Outside);
                values[VesselViewProvider.EvaUnloadedKey] = new List<object?>(Game.OutsideOnRails);
            }
            if (waited)
            {
                Engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = values }, Timeout);
            }
            else
            {
                Engine.Tick(ut, new KspSnapshot { Ut = ut, Values = values });
                Engine.WaitForTicksForTests(Timeout);
            }
            WaitForTheOutboxesToDrain(ut);
        }

        /// <summary>
        /// A topic that keeps only its newest frame loses every reading a later
        /// tick overwrites before the outbox pump has sent it, so a tick returns
        /// only once each screen's queue is empty and every report is the one
        /// its own tick produced.
        /// </summary>
        private void WaitForTheOutboxesToDrain(double ut)
        {
            var deadline = DateTime.UtcNow + Timeout;
            while (Engine.AnySessionHasQueuedFrames())
            {
                if (DateTime.UtcNow > deadline)
                {
                    throw new TimeoutException("the outboxes still held frames " + Timeout.TotalMilliseconds + " ms after the tick at UT " + ut);
                }
                Thread.Sleep(1);
            }
        }

        /// <summary>Takes in everything both screens have been sent up to now.</summary>
        public async Task SettleAsync()
        {
            var sent = await ReceiveAllSentAsync(Engine, new[] { _home, _far });
            TakeIn(sent[0], Home);
            TakeIn(sent[1], Far);
        }

        private static void TakeIn(List<string> received, CentreView view)
        {
            foreach (var raw in received)
            {
                TakeIn(raw, view);
            }
        }

        private static void TakeIn(string raw, CentreView view)
        {
            using var doc = JsonDocument.Parse(raw);
            var root = doc.RootElement;
            if (root.TryGetProperty("type", out var type) && type.GetString() == "stream-data"
                && root.TryGetProperty("payload", out var payload))
            {
                var meta = root.GetProperty("meta");
                var staleness = (Staleness)meta.GetProperty("staleness").GetInt32();
                if (staleness == Staleness.Recorded)
                {
                    view.RecordedTopics.Add(root.GetProperty("topic").GetString()!);
                }
                if (root.GetProperty("topic").GetString() == ChannelEngine.ConnectivityMetaTopic && payload.TryGetProperty("connected", out var connected))
                {
                    view.LinkReports.Add((
                        connected.GetBoolean(),
                        meta.GetProperty("validAt").GetDouble(),
                        meta.GetProperty("deliveredAt").GetDouble(),
                        staleness));
                }
                if (root.GetProperty("topic").GetString() == ScriptedContactUplink.ActiveTelemetryTopic && payload.ValueKind == JsonValueKind.Number)
                {
                    view.Telemetry.Add((
                        payload.GetDouble(),
                        meta.GetProperty("validAt").GetDouble(),
                        meta.GetProperty("deliveredAt").GetDouble(),
                        (Staleness)meta.GetProperty("staleness").GetInt32(),
                        meta.TryGetProperty("gapSinceUt", out var gap) && gap.ValueKind == JsonValueKind.Number ? gap.GetDouble() : (double?)null));
                }
                if (root.GetProperty("topic").GetString() == SystemViewProvider.ActiveVesselTopic && payload.ValueKind == JsonValueKind.Object)
                {
                    view.Flown.Add((payload.GetProperty("vesselId").GetString()!, meta.GetProperty("deliveredAt").GetDouble()));
                }
                if (root.GetProperty("topic").GetString() == ScriptedContactUplink.ActiveTelemetryTopic && payload.ValueKind == JsonValueKind.Null)
                {
                    view.TelemetryWithdrawals.Add(meta.GetProperty("deliveredAt").GetDouble());
                }
                view.Received(
                    root.GetProperty("topic").GetString()!,
                    payload.GetRawText(),
                    meta.GetProperty("validAt").GetDouble(),
                    meta.GetProperty("deliveredAt").GetDouble(),
                    meta.GetProperty("vantage").GetString()!);
            }
        }

        /// <summary>The screen that sat down at the home station chooses <paramref name="centre"/> as the centre it views from.</summary>
        public Task HomeScreenViewsFromAsync(string centre) =>
            _home.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));

        /// <summary>A further session sitting down at <paramref name="centre"/> now, and what its screen comes to hold.</summary>
        public async Task<(TestClient Client, CentreView View)> SitDownAtAsync(string centre, params string[] alsoSubscribe)
        {
            var client = await ConnectAtAsync(centre);
            foreach (var topic in alsoSubscribe)
            {
                Assert.Equal("subscribed", (await SubscribeAsync(client, topic, Timeout)).Name);
            }
            return (client, new CentreView());
        }

        /// <summary>Takes in everything <paramref name="client"/> has been sent up to now.</summary>
        public async Task SettleAsync(TestClient client, CentreView view) => TakeIn(await ReceiveAllSentAsync(Engine, client), view);

        private async Task<TestClient> ConnectAtAsync(string centre)
        {
            var client = await TestClient.ConnectAsync(Engine.BoundPort, Timeout);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));
            Assert.Equal("subscribed", (await SubscribeAsync(client, ContactPlanSource.ContactsTopic, Timeout)).Name);
            Assert.Equal("subscribed", (await SubscribeAsync(client, ContactPlanSource.RouteTopic, Timeout)).Name);
            Assert.Equal("subscribed", (await SubscribeAsync(client, ContactPlanSource.PathTopic, Timeout)).Name);
            Assert.Equal("subscribed", (await SubscribeAsync(client, ContactPlanSource.NetworkTopic, Timeout)).Name);
            Assert.Equal("subscribed", (await SubscribeAsync(client, ContactPlanSource.CommandCentreTopic, Timeout)).Name);
            if (_watchTelemetry)
            {
                Assert.Equal("subscribed", (await SubscribeAsync(client, ScriptedContactUplink.ActiveTelemetryTopic, Timeout)).Name);
                Assert.Equal("subscribed", (await SubscribeAsync(client, ChannelEngine.ConnectivityMetaTopic, Timeout)).Name);
                Assert.Equal("subscribed", (await SubscribeAsync(client, SystemViewProvider.ActiveVesselTopic, Timeout)).Name);
            }
            return client;
        }

        public async ValueTask DisposeAsync()
        {
            await _home.DisposeAsync();
            await _far.DisposeAsync();
            Engine.Stop();
            Engine.Dispose();
        }

        /// <summary>Ground stations under the ids the scripted game plans for.</summary>
        /// <summary>The relay as a crewed command centre, while the script says the engine lists it.</summary>
        private sealed class CrewedRelay : ICommandCentreSource
        {
            private readonly ScriptedContactGame _game;

            public CrewedRelay(ScriptedContactGame game) => _game = game;

            public string ProviderId => "reckoned-vantage-relay";

            public IEnumerable<ICommandCentre> Enumerate() =>
                _game.RelayIsEngineCentre && _game.RelayExists ? new ICommandCentre[] { new Crewed() } : new ICommandCentre[0];

            private sealed class Crewed : ICommandCentre
            {
                public string Id => ScriptedContactGame.Relay;

                public string DisplayName => "Relay";

                public CommandCentreKind Kind => CommandCentreKind.CrewedVessel;

                public int? BodyIndex => null;

                public double? Latitude => null;

                public double? Longitude => null;

                public bool IsActiveNow() => true;
            }
        }

        private sealed class ActiveSeat : ICommandCentreSource
        {
            public string ProviderId => "reckoned-vantage-seat";

            public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { new Seat() };

            private sealed class Seat : ICommandCentre
            {
                public string Id => ScriptedContactGame.Active;

                public string DisplayName => "Active craft";

                public CommandCentreKind Kind => CommandCentreKind.CrewedVessel;

                public int? BodyIndex => null;

                public double? Latitude => null;

                public double? Longitude => null;

                public bool IsActiveNow() => true;
            }
        }

        private sealed class Grounds : ICommandCentreSource
        {
            private readonly string[] _ids;

            public Grounds(params string[] ids) => _ids = ids;

            public string ProviderId => "reckoned-vantage-test";

            public IEnumerable<ICommandCentre> Enumerate() => _ids.Select(id => (ICommandCentre)new Ground(id));

            private sealed class Ground : ICommandCentre
            {
                public Ground(string id) => Id = id;

                public string Id { get; }

                public string DisplayName => Id;

                public CommandCentreKind Kind => CommandCentreKind.GroundStation;

                public int? BodyIndex => null;

                public double? Latitude => null;

                public double? Longitude => null;

                public bool IsActiveNow() => true;
            }
        }
    }
}
