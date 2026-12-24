using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Flight;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /*
     * Screens at every kind of command centre, some moving between them, watched through
     * craft switches and losses against what each centre could have heard by then.
     * <see cref="Scenario"/> holds more cases than are run here, since each takes several
     * seconds: add one to the theory to watch it
     */
    public class ScreensHearNothingEarlyTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private static readonly TimeSpan Quiet = TestBudgets.Quiet;
        private const string A = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string B = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string C = "cccccccc-0000-0000-0000-000000000000";
        private const string D = "dddddddd-0000-0000-0000-000000000000";
        private static readonly string[] All = { A, B, C, D };
        private const string Home = "ground:1home";
        private const string Far = "ground:2far";
        private const double SeatToOther = 6.0;
        private const string Following = "early-reading.following";
        private const string Plain = "early-reading.plain";
        private const string Cmd = "early-reading.act";
        private const string ActiveVessel = SystemViewProvider.ActiveVesselTopic;
        private const double Eps = 0.011;

        private static string Short(string? craft) => craft == null ? "-" : craft.Substring(0, 1).ToUpperInvariant();
        private static string Seat(string craft) => "vessel:" + craft;

        private sealed class CraftState
        {
            public bool Crewed;
            public bool Exists = true;
            public bool Connected = true;
            public double Home;
            public double Far;
        }

        private sealed class Frame
        {
            public string Topic = "";
            public double? Value;
            public double ValidAt;
            public double DeliveredAt;
            public string? Vantage;
            public int Epoch;
            public string? Source;
            public string? Craft => Value == null ? null : All[(int)Math.Floor(Value.Value / 1e6) - 1];
            public int Run => (int)Math.Floor((Value!.Value % 1e6) / 1e5);
            public double Ut => Value!.Value % 1e5;
        }

        private sealed class World
        {
            public ChannelEngine Engine = null!;
            public Up Uplink = null!;
            public readonly Dictionary<string, CraftState> Crafts = new()
            {
                [A] = new CraftState { Crewed = true, Home = 10, Far = 25 },
                [B] = new CraftState { Crewed = false, Home = 15, Far = 30 },
                [C] = new CraftState { Crewed = true, Home = 12, Far = 20 },
                [D] = new CraftState { Crewed = false, Home = 11, Far = 26, Exists = false },
            };
            public volatile string? Active = A;
            public string Scene = "FLIGHT";
            public volatile int Run;
            public double Now;
            public double PlantFar = double.NaN;
            public int TickNo;
            public readonly List<(int Tick, Action Act)> Hooks = new();
            public bool OnlyTheActiveCrewedCraftIsACentre;
            public readonly List<double> RewindUt = new() { double.NegativeInfinity };
            public readonly List<Dictionary<(string, string), List<(double Ut, double D)>>> Hist = new() { new() };
            public readonly List<(int Run, double Ut, string? Active)> Actives = new();
            public readonly List<(int Run, string Craft, double Ut, bool Recovered)> Losses = new();
            public readonly List<(string Tag, string Vantage, int Run, double Ut, string? Craft)> Sent = new();
            public readonly List<(string Tag, int Run, double Ut, string? Craft)> Ran = new();
            public readonly List<string> CommandNotes = new();

            public IEnumerable<string> AllVantages() => new[] { Home, Far }.Concat(All.Select(Seat));

            public double Geometric(string centre, string craft)
            {
                var s = Crafts[craft];
                if (centre == Seat(craft)) return 0.0;
                if (centre == Home) return s.Home;
                if (centre == Far) return s.Far;
                return SeatToOther;
            }

            public double Truth(string centre, string craft) =>
                centre != Seat(craft) && !Crafts[craft].Connected ? double.PositiveInfinity : Geometric(centre, craft);

            private double Told(string centre, string craft) =>
                centre == Far && !double.IsNaN(PlantFar) ? PlantFar : Geometric(centre, craft);

            public IEnumerable<string> CrewedCentres() => All.Where(c => Crafts[c].Exists && Crafts[c].Crewed && (!OnlyTheActiveCrewedCraftIsACentre || c == Active)).Select(Seat);

            public IEnumerable<string> Seats() => Active == null ? Enumerable.Empty<string>() : new[] { Seat(Active) };

            private KspSnapshot Snapshot(double ut)
            {
                var active = Active;
                if (active == null)
                {
                    return new KspSnapshot
                    {
                        Ut = ut,
                        Values = new Dictionary<string, object?> { ["delay"] = (double?)null, ["connected"] = (bool?)null, ["scene"] = Scene },
                    };
                }
                return new KspSnapshot
                {
                    Ut = ut,
                    Values = new Dictionary<string, object?>
                    {
                        ["vessel"] = new Dictionary<string, object?>
                        {
                            ["identity"] = new Dictionary<string, object?> { ["id"] = active, ["name"] = Short(active) },
                            ["reading"] = Reading(active, ut),
                        },
                        ["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = active, ["name"] = Short(active) },
                        ["delay"] = Crafts[active].Home,
                        ["connected"] = Crafts[active].Connected,
                        ["scene"] = Scene,
                    },
                };
            }

            public double Reading(string craft, double ut) => (Array.IndexOf(All, craft) + 1) * 1e6 + Run * 1e5 + ut;

            public void Tick(double ut)
            {
                TickNo++;
                var due = Hooks.Where(h => h.Tick == TickNo).ToList();
                foreach (var h in due)
                {
                    h.Act();
                }
                if (due.Count > 0)
                {
                    System.Threading.Thread.Sleep(60);
                }
                Now = ut;
                var hist = Hist[Run];
                Actives.Add((Run, ut, Active));
                foreach (var craft in All.Where(c => Crafts[c].Exists))
                {
                    foreach (var v in AllVantages())
                    {
                        if (!hist.TryGetValue((v, craft), out var list))
                        {
                            hist[(v, craft)] = list = new List<(double, double)>();
                        }
                        list.Add((ut, Truth(v, craft)));
                    }
                }

                var origins = new[] { Far }.Concat(CrewedCentres()).Concat(Seats()).Distinct().ToList();
                var fleet = new List<(string, string, double)>();
                foreach (var craft in All.Where(c => Crafts[c].Exists))
                {
                    foreach (var o in origins)
                    {
                        fleet.Add((o, craft, Told(o, craft)));
                    }
                }
                Engine.SetAuthorityDelays(fleet);
                foreach (var craft in All.Where(c => Crafts[c].Exists && c != Active))
                {
                    Engine.SetVesselDelay(craft, Crafts[craft].Home);
                    Engine.SetVesselConnectivity(craft, Crafts[craft].Connected);
                    Engine.WriteCraftSnapshot(craft, new KspSnapshot
                    {
                        Ut = ut,
                        Values = new Dictionary<string, object?>
                        {
                            ["vessel"] = new Dictionary<string, object?>
                            {
                                ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = Short(craft) },
                                ["reading"] = Reading(craft, ut),
                            },
                        },
                    });
                }
                var rows = new Dictionary<string, double>();
                if (Active != null)
                {
                    foreach (var o in origins)
                    {
                        rows[o] = Told(o, Active);
                    }
                }
                Engine.SetActiveVesselDelays(rows);
                TickAndWaitForOutboxes(Engine, ut, Snapshot(ut), Timeout);
            }

            public void Run_(double from, double to, Action<double>? each = null)
            {
                for (var ut = from; ut <= to; ut += 1.0)
                {
                    each?.Invoke(ut);
                    Tick(ut);
                }
            }

            public void Rewind(double toUt, string scene, Action? state = null)
            {
                Engine.SetGameState(GamePhase.Loading, scene);
                Run++;
                Hist.Add(new());
                RewindUt.Add(toUt);
                Scene = scene;
                state?.Invoke();
                Tick(toUt);
                Engine.SetGameState(GamePhase.Ready, scene);
            }

            public void Command(string tag, string vantage, bool seen = true)
            {
                Sent.Add((tag, vantage, Run, Now, Active));
                try
                {
                    Engine.DispatchCommandAndWait(
                        Cmd, tag, vantage,
                        r => { lock (CommandNotes) CommandNotes.Add(tag + " answered at UT " + Now + ": " + Describe(r)); },
                        Timeout,
                        topic: Plain,
                        onRefused: (code, reason) => { lock (CommandNotes) CommandNotes.Add(tag + " refused at UT " + Now + ": " + code + " " + reason); },
                        seenVesselId: seen ? Active : null);
                }
                catch (Exception ex)
                {
                    lock (CommandNotes) CommandNotes.Add(tag + " threw: " + ex.Message);
                }
            }

            private static string Describe(object? r) =>
                r is CommandResult c ? "result code=" + c.ErrorCode + " " + c.Detail : (r?.ToString() ?? "null");
        }

        private sealed class Screen
        {
            public string Name = "";
            public string Kind = "";
            public string? SeatOf;
            public string[] LegKinds = Array.Empty<string>();
            public List<(double Ut, string Kind)> Moves = new();
            public TestClient Client = null!;
            public List<StreamData<object?>> Opening = new();
            public List<Frame> Frames = new();
        }

        private static async Task<Screen> Open(World w, string name, string kind, string? vantage, string? seatOf = null)
        {
            var client = await TestClient.ConnectAsync(w.Engine.BoundPort, Timeout);
            if (vantage != null)
            {
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
            }
            foreach (var topic in new[] { Following, Plain, ActiveVessel })
            {
                await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
            }
            var screen = new Screen { Name = name, Kind = kind, SeatOf = seatOf, Client = client };
            screen.Opening = await DrainAllStreamDataAsync(client, Quiet);
            return screen;
        }

        private static async Task<List<Screen>> OpenSet(World w, string prefix, bool seats)
        {
            var tasks = new List<Task<Screen>>
            {
                Open(w, prefix + "fresh", "home", null),
                Open(w, prefix + "pilot", "pilot", ChannelEngine.ActiveCraftVantage),
                Open(w, prefix + "far", "far", Far),
            };
            if (seats)
            {
                tasks.Add(Open(w, prefix + "seatA", "seat", Seat(A), A));
                tasks.Add(Open(w, prefix + "seatC", "seat", Seat(C), C));
            }
            return (await Task.WhenAll(tasks)).ToList();
        }

        private static string? ActiveAt(World w, int run, double ut)
        {
            string? active = null;
            var any = false;
            foreach (var a in w.Actives)
            {
                if (a.Run == run && a.Ut <= ut + Eps)
                {
                    active = a.Active;
                    any = true;
                }
            }
            return any ? active : w.Actives.First(a => a.Run == run).Active;
        }

        private static string Expected(World w, Screen s, int run, double ut)
        {
            switch (s.Kind)
            {
                case "home": return Home;
                case "far": return Far;
                case "seat": return Seat(s.SeatOf!);
                case "mv":
                    return CentresOf(w, LegAt(s, ut), ut).Last();
                default:
                    var active = ActiveAt(w, run, ut);
                    return active == null ? Home : Seat(active);
            }
        }

        private static string? VantageArg(string kind) => kind switch { "home" => Home, "far" => Far, "seatA" => Seat(A), _ => ChannelEngine.ActiveCraftVantage };

        private static IEnumerable<string> CentresOf(World w, string kind, double ut)
        {
            switch (kind)
            {
                case "home": yield return Home; break;
                case "far": yield return Far; break;
                case "seatA": yield return Seat(A); break;
                default:
                    yield return Home;
                    foreach (var a in w.Actives)
                    {
                        if (a.Active != null && Math.Abs(a.Ut - ut) <= 2.0 + Eps) yield return Seat(a.Active);
                    }
                    break;
            }
        }

        private static string LegAt(Screen s, double ut)
        {
            var kind = s.LegKinds[0];
            foreach (var m in s.Moves)
            {
                if (m.Ut <= ut + Eps) kind = m.Kind;
            }
            return kind;
        }

        private static void Move(World w, Screen s, string kind)
        {
            s.Client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = VantageArg(kind)! })).GetAwaiter().GetResult();
            foreach (var topic in new[] { Following, Plain, ActiveVessel })
            {
                s.Client.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = topic })).GetAwaiter().GetResult();
                s.Client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic })).GetAwaiter().GetResult();
            }
            s.Moves.Add((w.Now, kind));
        }

        private static bool CouldHaveArrived(World w, int run, string centre, string craft, double from, double by)
        {
            if (!w.Hist[run].TryGetValue((centre, craft), out var list)) return false;
            foreach (var (ut, d) in list)
            {
                if (ut >= from - Eps && ut <= by + Eps && ut + d <= by + Eps) return true;
            }
            return false;
        }

        private static double DelayAt(World w, int run, string centre, string craft, double at)
        {
            var d = double.NaN;
            if (!w.Hist[run].TryGetValue((centre, craft), out var list)) return d;
            foreach (var (ut, dd) in list)
            {
                if (ut <= at + Eps) d = dd;
            }
            return d;
        }

        private static string F(double v) => v.ToString("0.###", CultureInfo.InvariantCulture);

        private sealed class Findings
        {
            public readonly List<string> Hard = new();
            public readonly List<string> Info = new();
        }

        private static async Task<Findings> Finish(World w, List<Screen> screens)
        {
            var drained = await Task.WhenAll(screens.Select(s => DrainAllStreamDataAsync(s.Client, Quiet)));
            var findings = new Findings();
            for (var i = 0; i < screens.Count; i++)
            {
                var s = screens[i];
                foreach (var f in s.Opening.Concat(drained[i]))
                {
                    if (f.Topic != Following && f.Topic != Plain) continue;
                    s.Frames.Add(new Frame
                    {
                        Topic = f.Topic,
                        Value = f.Payload == null ? (double?)null : Convert.ToDouble(f.Payload, CultureInfo.InvariantCulture),
                        ValidAt = f.Meta.ValidAt,
                        DeliveredAt = f.Meta.DeliveredAt,
                        Vantage = f.Meta.Vantage,
                        Epoch = f.Meta.TimelineEpoch,
                        Source = f.Meta.Source?.ToString(),
                    });
                }

                var strict = 0;
                var vantageOdd = new Dictionary<string, int>();
                foreach (var topic in new[] { Following, Plain })
                {
                    var maxRun = 0;
                    var frames = s.Frames.Where(f => f.Topic == topic).ToList();
                    var shown = new List<Frame>();
                    Frame? newest = null;
                    foreach (var f in frames)
                    {
                        if (newest == null || f.Epoch > newest.Epoch || (f.Epoch == newest.Epoch && (f.Vantage != newest.Vantage || f.ValidAt >= newest.ValidAt)))
                        {
                            newest = f;
                            shown.Add(f);
                        }
                    }
                    var held = shown.Where((f, k) => k == shown.Count - 1 || shown[k + 1].DeliveredAt - f.DeliveredAt >= 1.5).ToList();
                    foreach (var f in frames)
                    {
                        if (f.Value == null)
                        {
                            continue;
                        }
                        var craft = f.Craft!;
                        var where = s.Name + " " + (topic == Following ? "following" : "plain") + ": " + Short(craft) + " of UT " + F(f.Ut) + " (run " + f.Run + ", epoch " + f.Epoch + ") delivered at " + F(f.DeliveredAt) + " read at " + f.Vantage;
                        if (f.Run < maxRun && f.Ut > w.RewindUt[maxRun] + Eps)
                        {
                            findings.Hard.Add((held.Contains(f) ? "GHOST-SHOWN " : "GHOST ") + where + ": a reading of an abandoned timeline after one of the new");
                            continue;
                        }
                        if (f.Run < maxRun)
                        {
                            continue;
                        }
                        maxRun = Math.Max(maxRun, f.Run);
                        if (Math.Abs(f.Ut - f.ValidAt) > Eps)
                        {
                            findings.Info.Add("VALIDAT " + where + " says valid at " + F(f.ValidAt));
                        }
                        var centre = Expected(w, s, f.Run, f.DeliveredAt);
                        if (s.Kind == "mv")
                        {
                            var anyLeg = s.LegKinds.SelectMany(k => CentresOf(w, k, f.DeliveredAt)).ToList();
                            if (f.Vantage == null || !anyLeg.Contains(f.Vantage))
                            {
                                findings.Hard.Add("VANTAGE " + where + ": the screen was never at that centre (" + string.Join(" to ", s.LegKinds) + ")");
                                continue;
                            }
                            centre = f.Vantage;
                            if (w.Run == 0)
                            {
                                var settled = !s.Moves.Any(m => f.DeliveredAt >= m.Ut - Eps && f.DeliveredAt <= m.Ut + 2.0 + Eps);
                                var leg = LegAt(s, f.DeliveredAt);
                                if (settled && !CentresOf(w, leg, f.DeliveredAt).Contains(f.Vantage))
                                {
                                    var line = "STALE-CENTRE " + where + ": the screen had moved to " + leg + " by then (moves at " + string.Join(", ", s.Moves.Select(m => F(m.Ut) + " to " + m.Kind)) + ")";
                                    if (leg == "seatA") findings.Info.Add(line); else findings.Hard.Add(line);
                                }
                            }
                        }
                        if (f.Vantage != centre)
                        {
                            var key = (f.Vantage ?? "null") + " expected " + centre;
                            vantageOdd[key] = vantageOdd.TryGetValue(key, out var n) ? n + 1 : 1;
                        }
                        if (!CouldHaveArrived(w, f.Run, centre, craft, f.Ut, f.DeliveredAt))
                        {
                            findings.Hard.Add("EARLY " + where + ", " + F(f.DeliveredAt - f.Ut) + " s after it was made; the screen stands at " + centre + ", delay then " + F(DelayAt(w, f.Run, centre, craft, f.Ut)) + " s, at delivery " + F(DelayAt(w, f.Run, centre, craft, f.DeliveredAt)) + " s");
                        }
                        if (CouldHaveArrived(w, f.Run, centre, craft, f.Ut, f.DeliveredAt) && f.DeliveredAt - f.Ut < DelayAt(w, f.Run, centre, craft, f.Ut) - Eps)
                        {
                            strict++;
                        }
                    }

                    foreach (var loss in w.Losses)
                    {
                        var centre = Expected(w, s, loss.Run, loss.Ut - 1.0);
                        var d = DelayAt(w, loss.Run, centre, loss.Craft, loss.Ut - 1.0);
                        var frames0 = frames;
                        frames = held;
                        var told = frames.FindIndex(f => f.Value == null && f.ValidAt >= loss.Ut - 1.0 - Eps);
                        var seenBefore = frames.Any(f => f.Value != null && f.Craft == loss.Craft && f.Run == loss.Run);
                        if (!seenBefore) { frames = frames0; continue; }
                        if (told < 0)
                        {
                            findings.Info.Add("NOT-TOLD " + s.Name + " " + topic + ": never told " + Short(loss.Craft) + " was gone (lost " + F(loss.Ut) + ", delay " + F(d) + ")");
                            frames = frames0;
                            continue;
                        }
                        var notice = frames[told];
                        var flownSince = w.Actives.Any(a => a.Run == loss.Run && a.Ut >= loss.Ut && a.Ut <= notice.DeliveredAt + 1.0 + Eps && a.Active != null);
                        if (s.Kind != "mv" && !loss.Recovered && !flownSince && !double.IsInfinity(d) && notice.DeliveredAt < loss.Ut - 1.0 + d - Eps)
                        {
                            findings.Hard.Add("LOSS-EARLY " + s.Name + " " + topic + ": told " + Short(loss.Craft) + " was gone at " + F(notice.DeliveredAt) + " (valid " + F(notice.ValidAt) + ", read at " + notice.Vantage + "), lost at " + F(loss.Ut) + " with " + F(d) + " s of delay to " + centre);
                        }
                        for (var k = told + 1; k < frames.Count; k++)
                        {
                            var later = frames[k];
                            if (later.Value != null && later.Craft == loss.Craft && later.Run == loss.Run)
                            {
                                (s.Kind == "mv" ? findings.Info : findings.Hard).Add("FLIES-AGAIN " + s.Name + " " + topic + ": told " + Short(loss.Craft) + " was gone at " + F(notice.DeliveredAt) + ", then shown its reading of UT " + F(later.Ut) + " at " + F(later.DeliveredAt) + " read at " + later.Vantage + " epoch " + later.Epoch);
                                break;
                            }
                        }
                        frames = frames0;
                    }
                }
                findings.Info.Add("COUNT " + s.Name + ": " + s.Frames.Count + " frames, " + strict + " sooner than the delay when made but not sooner than a later delay allows"
                    + (vantageOdd.Count > 0 ? "; read at " + string.Join("; ", vantageOdd.Select(p => p.Key + " x" + p.Value)) : ""));
            }

            foreach (var ran in w.Ran.ToList())
            {
                var sent = w.Sent.First(x => x.Tag == ran.Tag);
                var what = "command " + ran.Tag + " sent from " + sent.Vantage + " at UT " + F(sent.Ut) + " to " + Short(sent.Craft) + " (run " + sent.Run + ") ran at UT " + F(ran.Ut) + " with " + Short(ran.Craft) + " active (run " + ran.Run + ")";
                if (ran.Craft != sent.Craft || ran.Run != sent.Run)
                {
                    findings.Hard.Add("CMD-WRONG " + what);
                    continue;
                }
                if (sent.Craft != null && !CouldHaveArrived(w, sent.Run, sent.Vantage, sent.Craft, sent.Ut, ran.Ut))
                {
                    findings.Hard.Add("CMD-EARLY " + what + ", delay when sent " + F(DelayAt(w, sent.Run, sent.Vantage, sent.Craft, sent.Ut)));
                    continue;
                }
                findings.Info.Add("CMD-OK " + what);
            }
            foreach (var sent in w.Sent.Where(x => w.Ran.All(r => r.Tag != x.Tag)))
            {
                findings.Info.Add("CMD-NOT-RUN " + sent.Tag + " from " + sent.Vantage + " at UT " + F(sent.Ut) + " to " + Short(sent.Craft));
            }
            lock (w.CommandNotes) findings.Info.AddRange(w.CommandNotes.Select(n => "CMD-NOTE " + n));

            foreach (var s in screens)
            {
                await s.Client.DisposeAsync();
            }
            return findings;
        }

        private static async Task<Findings> Drive(Func<World, Func<Task>, Task> script, Action<World>? setup = null)
        {
            var w = new World();
            setup?.Invoke(w);
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            w.Engine = engine;
            w.Uplink = new Up(w);
            engine.RegisterCommandCentreSource(new Dyn("watch-ground", CommandCentreKind.GroundStation, () => new[] { Home, Far }));
            engine.RegisterCommandCentreSource(new Dyn("watch-crewed", CommandCentreKind.CrewedVessel, () => w.CrewedCentres().ToArray()));
            engine.RegisterCommandCentreSeatSource(new Dyn("watch-seat", CommandCentreKind.CrewedVessel, () => w.Seats().ToArray()));
            engine.RegisterUplink(w.Uplink);
            engine.Start();
            try
            {
                w.Run_(1000, 1001);
                var screens = await OpenSet(w, "", seats: true);
                w.Run_(1002, 1036);
                w.Command("far-before", Far);
                w.Command("home-before", Home);
                w.Command("home-noseen", Home, seen: false);
                w.Run_(1037, 1039);
                if (w.Active != null)
                {
                    w.Command("seat-before", Seat(w.Active));
                }
                var pairs = new[] { ("home", "far"), ("far", "home"), ("home", "seatA"), ("seatA", "home"), ("pilot", "far"), ("far", "pilot") };
                var whens = new[] { ("before", 0), ("during", 1), ("after", 2) };
                var movers = await Task.WhenAll(pairs.SelectMany(p => whens.Select(async t =>
                {
                    var mv = await Open(w, "mv-" + p.Item1 + "-" + p.Item2 + "-" + t.Item1, "mv", p.Item1 == "home" ? null : VantageArg(p.Item1));
                    mv.LegKinds = new[] { p.Item1, p.Item2 };
                    return (mv, t.Item2);
                })));
                foreach (var (mv, offset) in movers)
                {
                    screens.Add(mv);
                    w.Hooks.Add((w.TickNo + 1 + offset, () => Move(w, mv, mv.LegKinds[1])));
                    w.Hooks.Add((w.TickNo + 13 + offset, () => Move(w, mv, mv.LegKinds[0])));
                }
                w.Run_(1040, 1040);
                await script(w, async () =>
                {
                    screens.AddRange(await OpenSet(w, "late-", seats: false));
                });
                return await Finish(w, screens);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Lose(World w, string craft, string scene, bool recovered = false)
        {
            w.Crafts[craft].Exists = false;
            w.Active = null;
            w.Scene = scene;
            w.Losses.Add((w.Run, craft, w.Now + 1.0, recovered));
        }

        private static void LeaveForSpaceCenter(World w)
        {
            w.Engine.SetGameState(GamePhase.Loading, "SPACECENTER");
            w.Active = null;
            w.Scene = "SPACECENTER";
            w.Run_(w.Now + 1.0, w.Now + 3.0);
            w.Engine.SetGameState(GamePhase.Ready, "SPACECENTER");
        }

        private static void ReturnToFlight(World w, string craft)
        {
            w.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
            w.Active = craft;
            w.Scene = "FLIGHT";
            w.Run_(w.Now + 1.0, w.Now + 2.0);
            w.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
        }

        private static async Task Scenario(string name, World w, Func<Task> late)
        {
            void Go(double seconds, Action<double>? each = null) => w.Run_(w.Now + 1.0, w.Now + seconds, each);
            switch (name)
            {
                case "steady":
                    Go(3); await late(); Go(60);
                    break;
                case "planted":
                    w.PlantFar = 5.0;
                    Go(3); await late(); Go(40);
                    break;
                case "switch-A-B-back":
                    w.Active = B; Go(3); await late(); Go(17); w.Active = A; Go(50);
                    break;
                case "switch-B-C-back":
                    w.Active = C; Go(3); await late(); Go(17); w.Active = B; Go(50);
                    break;
                case "switch-A-C-back":
                    w.Active = C; Go(3); await late(); Go(17); w.Active = A; Go(50);
                    break;
                case "switch-quick":
                    w.Active = B; Go(2); w.Active = A; Go(2); w.Active = C; Go(2); w.Active = B; Go(1); await late(); Go(45);
                    break;
                case "lost-A-flight":
                    Lose(w, A, "FLIGHT"); Go(3); await late(); Go(45);
                    break;
                case "lost-A-spacecenter":
                    Lose(w, A, "SPACECENTER"); Go(3); await late(); Go(45);
                    break;
                case "lost-B-flight":
                    Lose(w, B, "FLIGHT"); Go(3); await late(); Go(45);
                    break;
                case "lost-B-spacecenter":
                    Lose(w, B, "SPACECENTER"); Go(3); await late(); Go(45);
                    break;
                case "lost-A-then-fly-C-late":
                    Lose(w, A, "SPACECENTER"); Go(3); await late(); Go(42); w.Active = C; w.Scene = "FLIGHT"; Go(40);
                    break;
                case "lost-A-then-fly-B-early":
                    Lose(w, A, "SPACECENTER"); Go(4); w.Active = B; w.Scene = "FLIGHT"; Go(2); await late(); Go(50);
                    break;
                case "lost-B-then-fly-A-early":
                    Lose(w, B, "SPACECENTER"); Go(4); w.Active = A; w.Scene = "FLIGHT"; Go(2); await late(); Go(50);
                    break;
                case "lost-B-then-fly-C-late":
                    Lose(w, B, "SPACECENTER"); Go(3); await late(); Go(42); w.Active = C; w.Scene = "FLIGHT"; Go(40);
                    break;
                case "recovered-A":
                case "recovered-B":
                    {
                        var craft = w.Active!;
                        Lose(w, craft, "SPACECENTER", recovered: true);
                        Go(1);
                        w.Uplink.Ended!.Publish(new FlightEnded { FlightId = "f1", VesselId = craft, VesselName = Short(craft), Reason = FlightEndReason.Recovered, Ut = w.Now }, w.Now);
                        Go(2); await late(); Go(45);
                        break;
                    }
                case "undock-stay":
                    w.Crafts[D].Exists = true; Go(3); await late(); Go(45);
                    break;
                case "undock-move":
                    w.Crafts[D].Exists = true; w.Active = D; Go(3); await late(); Go(17); w.Active = A; Go(40);
                    break;
                case "dock-A-into-C":
                    w.Crafts[A].Exists = false; w.Active = C; Go(3); await late(); Go(45);
                    break;
                case "dock-B-into-A":
                    w.Crafts[B].Exists = false; Go(3); await late(); Go(45);
                    break;
                case "dock-B-into-C":
                    w.Crafts[B].Exists = false; w.Active = C; Go(3); await late(); Go(45);
                    break;
                case "eva-and-board":
                    w.Crafts[A].Crewed = false; Go(3); await late(); Go(17); w.Crafts[A].Crewed = true; Go(40);
                    break;
                case "revert":
                    w.Rewind(1005, "FLIGHT"); Go(3); await late(); Go(60);
                    break;
                case "quickload-other-craft":
                    w.Active = B; Go(15); w.Rewind(1030, "FLIGHT", () => w.Active = A); Go(3); await late(); Go(60);
                    break;
                case "quickload-after-loss":
                    Lose(w, A, "FLIGHT"); Go(8); w.Rewind(1030, "FLIGHT", () => { w.Crafts[A].Exists = true; w.Active = A; }); Go(3); await late(); Go(60);
                    break;
                case "quickload-after-loss-told":
                    Lose(w, A, "FLIGHT"); Go(35); w.Rewind(1030, "FLIGHT", () => { w.Crafts[A].Exists = true; w.Active = A; }); Go(3); await late(); Go(60);
                    break;
                case "spacecenter-and-back":
                    LeaveForSpaceCenter(w); Go(2); await late(); Go(15); ReturnToFlight(w, A); Go(50);
                    break;
                case "spacecenter-then-other":
                    LeaveForSpaceCenter(w); Go(2); await late(); Go(15); ReturnToFlight(w, B); Go(50);
                    break;
                case "spacecenter-from-B-and-back":
                    LeaveForSpaceCenter(w); Go(2); await late(); Go(15); ReturnToFlight(w, B); Go(50);
                    break;
                case "blackout":
                    w.Crafts[w.Active!].Connected = false; Go(3); await late(); Go(17); w.Crafts[w.Active!].Connected = true; Go(50);
                    break;
                case "blackout-switch":
                    w.Crafts[A].Connected = false; Go(8); w.Active = B; Go(3); await late(); Go(17); w.Active = A; Go(10); w.Crafts[A].Connected = true; Go(50);
                    break;
                case "blackout-background":
                    w.Crafts[B].Connected = false; Go(8); w.Active = B; Go(3); await late(); Go(17); w.Crafts[B].Connected = true; Go(50);
                    break;
                case "delay-grows":
                    Go(40, _ => { w.Crafts[A].Home += 0.5; w.Crafts[A].Far += 0.5; }); await late(); Go(60);
                    break;
                case "delay-falls":
                    Go(40, _ => { w.Crafts[A].Home -= 0.5; w.Crafts[A].Far -= 0.5; }); await late(); Go(60);
                    break;
                case "delay-step-down":
                    w.Crafts[A].Home = 10; w.Crafts[A].Far = 20; Go(3); await late(); Go(70);
                    break;
                case "delay-step-up":
                    w.Crafts[A].Home = 40; w.Crafts[A].Far = 60; Go(3); await late(); Go(90);
                    break;
                case "delay-falls-then-switch":
                    Go(10, _ => { w.Crafts[A].Home -= 0.5; w.Crafts[A].Far -= 0.5; }); w.Active = B; Go(3); await late(); Go(10); w.Active = A; Go(60);
                    break;
                default:
                    throw new ArgumentException(name);
            }
        }

        private static Action<World>? SetupFor(string full)
        {
            var strict = full.EndsWith("+strict");
            var inner = SetupInner(strict ? full.Substring(0, full.Length - 7) : full);
            return w =>
            {
                w.OnlyTheActiveCrewedCraftIsACentre = strict;
                inner?.Invoke(w);
            };
        }

        private static Action<World>? SetupInner(string name) => name switch
        {
            "switch-B-C-back" or "lost-B-flight" or "lost-B-spacecenter" or "lost-B-then-fly-A-early" or "lost-B-then-fly-C-late" or "recovered-B" or "dock-B-into-C" or "spacecenter-from-B-and-back" => w => w.Active = B,
            "delay-falls" or "delay-step-down" or "delay-falls-then-switch" => w => { w.Crafts[A].Home = 40; w.Crafts[A].Far = 60; },
            _ => null,
        };

        [Fact]
        public async Task ThePlantedEarlyDeliveryIsCaught()
        {
            var findings = await Drive((w, late) => Scenario("planted", w, late));
            Assert.Contains(findings.Hard, h => h.StartsWith("EARLY far") || h.StartsWith("EARLY late-far"));
            Assert.DoesNotContain(findings.Hard, h => !h.Contains("far"));
        }

        [Theory]
        [InlineData("steady")]
        [InlineData("lost-B-then-fly-A-early")]
        [InlineData("blackout-background")]
        [InlineData("blackout-switch+strict")]
        [InlineData("switch-A-C-back+strict")]
        public async Task NothingReachesAScreenBeforeItsSignalCould(string name)
        {
            var findings = await Drive((w, late) => Scenario(name.Replace("+strict", ""), w, late), SetupFor(name));
            Assert.True(findings.Hard.Count == 0, findings.Hard.Count + " findings:\n" + string.Join("\n", findings.Hard.Take(25)));
        }

        private sealed class Dyn : ICommandCentreSource
        {
            private readonly CommandCentreKind _kind;
            private readonly Func<string[]> _ids;

            public Dyn(string providerId, CommandCentreKind kind, Func<string[]> ids)
            {
                ProviderId = providerId;
                _kind = kind;
                _ids = ids;
            }

            public string ProviderId { get; }

            public IEnumerable<ICommandCentre> Enumerate() => _ids().Select(id => (ICommandCentre)new Place(id, _kind)).ToList();

            private sealed class Place : ICommandCentre
            {
                public Place(string id, CommandCentreKind kind)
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

        private sealed class Up : ISitrepUplink
        {
            private readonly World _world;

            public Up(World world) => _world = world;

            public IChannelPublisher? Ended { get; private set; }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            private static ChannelDeclaration Channel(string topic) => new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
            };

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "early-reading",
                Name = "early reading watch",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(Following), Channel(Plain),
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Event,
                        Topic = FlightTopics.EndedTopic,
                        Delivery = Delivery.ReliableOrdered,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = ActiveVessel,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.TrueNow,
                    },
                },
                Commands = new List<CommandDeclaration>
                {
                    new CommandDeclaration { Command = Cmd, Delay = DelayRole.Delayed, Subject = Plain },
                },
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
                Ended = host.Publisher(FlightTopics.EndedTopic);
                host.AddChannelSource(Following, s => Vessel(s, "reading"));
                host.AddChannelSource(Plain, s => Vessel(s, "reading"));
                host.AddChannelSource(ActiveVessel, s => s != null && s.Values.TryGetValue("activeVessel", out var active) && active is Dictionary<string, object?> named ? named["vesselId"] : null);
                ((ICraftLaneHost)host).FollowActiveCraft(Following);
                host.SetSignalDelaySource(s => new CommsDelay
                {
                    OneWaySeconds = s != null && s.Values.TryGetValue("delay", out var raw) && raw != null ? Convert.ToDouble(raw) : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(s => s != null && s.Values.TryGetValue("connected", out var raw) && raw != null ? Convert.ToBoolean(raw) : (bool?)null);
                host.AddCommandHandler<string, string>(Cmd, tag =>
                {
                    lock (_world.Ran) _world.Ran.Add((tag, _world.Run, _world.Now, _world.Active));
                    return "done";
                });
            }
        }
    }
}
