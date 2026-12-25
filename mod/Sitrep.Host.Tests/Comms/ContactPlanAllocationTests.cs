using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    /// <summary>What replanning costs in memory while one craft flies through the air among a network of relays.</summary>
    public class ContactPlanAllocationTests
    {
        private const double KerbinMu = 3.5316e12;
        private const double KerbinRadius = 600_000.0;
        private const double KerbinDay = 21_549.425;
        private const int Kerbin = 1;
        private const double SunMu = 1.1723328e18;

        /// <summary>The stock system's shape: a star, seven planets and nine moons.</summary>
        private static readonly SystemBody[] Bodies = System17();

        private static SystemBody[] System17()
        {
            SystemBody Planet(double sma, double ecc, double day) => new SystemBody(0, new OrbitElements(sma, ecc, 0.02, 0.3, 0.4, 0.5, 0.0, SunMu), day, 0.0);
            SystemBody Moon(int parent, double sma, double mu, double day) => new SystemBody(parent, new OrbitElements(sma, 0.01, 0.03, 0.1, 0.2, 0.9, 0.0, mu), day, 0.0);
            return new[]
            {
                new SystemBody(-1, null),
                new SystemBody(0, new OrbitElements(13_599_840_256.0, 0.0, 0.0, 0.0, 0.0, 3.14, 0.0, SunMu), KerbinDay, 0.0),
                Moon(1, 12_000_000.0, KerbinMu, 138_984.4),
                Moon(1, 47_000_000.0, KerbinMu, 40_400.0),
                Planet(5_263_138_304.0, 0.2, 1_210_000.0),
                Planet(9_832_684_544.0, 0.01, 80_500.0),
                Planet(20_726_155_264.0, 0.051, 65_517.9),
                Moon(6, 3_200_000.0, 3.0136321e11, 65_517.9),
                Moon(5, 31_500_000.0, 8.1717302e12, 28_255.0),
                Planet(68_773_560_320.0, 0.05, 36_000.0),
                Moon(9, 27_184_000.0, 2.82528e14, 52_980.9),
                Moon(9, 43_152_000.0, 2.82528e14, 105_962.1),
                Moon(9, 68_500_000.0, 2.82528e14, 211_926.4),
                Moon(9, 128_500_000.0, 2.82528e14, 544_507.4),
                Moon(9, 179_890_000.0, 2.82528e14, 901_902.6),
                Planet(40_839_348_203.0, 0.145, 34_800.0),
                Planet(90_118_820_000.0, 0.26, 19_460.0),
            };
        }

        private static readonly double[] Radii =
        {
            261_600_000, 600_000, 200_000, 60_000, 250_000, 700_000, 320_000, 130_000, 13_000,
            6_000_000, 500_000, 300_000, 600_000, 65_000, 44_000, 138_000, 210_000,
        };

        private static readonly PlanNode[] Stations = Enumerable.Range(0, 6)
            .Select(i => PlanNode.OnSurface("ground:S" + i, Kerbin, RotatingGroundStation.FromLatitudeLongitude(
                (i % 3) * 0.2, i * Math.PI / 3.0, 0.0, KerbinDay, KerbinRadius + 70.0, 0.0)))
            .ToArray();

        private static readonly PlanGround Ground =
            new PlanGround(Stations, Bodies, Kerbin, index => index >= 0 && index < Radii.Length ? Radii[index] : 0.0);

        private static readonly string[] CraftIds = { "vessel:air", "vessel:r1", "vessel:r2", "vessel:r3", "vessel:mun", "vessel:duna" };

        private static Dictionary<string, CraftLink> LinksOf(string id)
        {
            var links = new Dictionary<string, CraftLink>();
            foreach (var other in CraftIds.Where(c => c != id))
            {
                links[other] = new CraftLink(5.0e8, null);
            }
            foreach (var station in Stations)
            {
                links[station.Id] = new CraftLink(5.0e10, null);
            }
            return links;
        }

        private static readonly CraftState[] Relays =
        {
            Coasting("vessel:r1", Kerbin, new OrbitElements(3_463_334.0, 0.001, 0.1, 0.0, 0.0, 0.0, 0.0, KerbinMu)),
            Coasting("vessel:r2", Kerbin, new OrbitElements(3_463_334.0, 0.001, 0.1, 0.0, 0.0, 2.1, 0.0, KerbinMu)),
            Coasting("vessel:r3", Kerbin, new OrbitElements(3_463_334.0, 0.001, 0.1, 0.0, 0.0, 4.2, 0.0, KerbinMu)),
            Coasting("vessel:mun", 2, new OrbitElements(260_000.0, 0.01, 0.4, 0.0, 0.0, 0.0, 0.0, 6.5138398e10)),
            Coasting("vessel:duna", 6, new OrbitElements(900_000.0, 0.02, 0.4, 0.0, 0.0, 0.0, 0.0, 3.0136321e11)),
        };

        private static CraftState Coasting(string id, int body, OrbitElements orbit) =>
            CraftState.Orbiting(id, 0.0, body, orbit, null, null, true, LinksOf(id));

        /// <summary>
        /// The craft as each capture reads it, one a second: the drag-free conic
        /// through where it is, which the air or its engine has already moved it
        /// off by the next.
        /// </summary>
        private static IEnumerable<CraftState> Flight(double altitude, double up, double along, Func<double, double, double, (double Up, double Along)> push, int seconds)
        {
            double r = KerbinRadius + altitude, longitude = 0.3, vr = up, vt = along;
            for (var s = 0; s < seconds && r > KerbinRadius + 80.0; s++)
            {
                var ut = 100_000.0 + s;
                yield return CraftState.Orbiting("vessel:air", ut, Kerbin, Conic(r, longitude, vr, vt, ut), null, null, true, LinksOf("vessel:air"));
                for (var k = 0; k < 50; k++)
                {
                    const double dt = 0.02;
                    var (pu, pa) = push(r - KerbinRadius, vr, vt);
                    var ar = pu - (KerbinMu / (r * r)) + (vt * vt / r);
                    var at = pa - (vr * vt / r);
                    vr += ar * dt;
                    vt += at * dt;
                    r += vr * dt;
                    longitude += vt / r * dt;
                }
            }
        }

        private static (double Up, double Along) Drag(double altitude, double vr, double vt, double k)
        {
            var wind = vt - (2.0 * Math.PI * (KerbinRadius + altitude) / KerbinDay);
            var speed = Math.Sqrt((vr * vr) + (wind * wind));
            var a = k * 1.2 * Math.Exp(-altitude / 5_600.0) * speed;
            return (-a * vr, -a * wind);
        }

        private static List<CraftState> Descent() => Flight(69_000.0, -60.0, 2_250.0,
            (alt, vr, vt) => Drag(alt, vr, vt, alt < 4_000.0 ? 0.1 : 0.0008), 1_500).ToList();

        private static List<CraftState> Ascent() => Flight(100.0, 0.0, 2.0 * Math.PI * KerbinRadius / KerbinDay,
            (alt, vr, vt) =>
            {
                var (u, a) = Drag(alt, vr, vt, 0.0001);
                var pitch = Math.Min(1.0, alt / 45_000.0) * Math.PI / 2.0;
                return (u + (17.0 * Math.Cos(pitch)), a + (17.0 * Math.Sin(pitch)));
            }, 190).ToList();

        private static OrbitElements Conic(double r, double longitude, double vr, double vt, double ut)
        {
            var h = r * vt;
            var energy = (((vt * vt) + (vr * vr)) / 2.0) - (KerbinMu / r);
            var sma = -KerbinMu / (2.0 * energy);
            var eCos = (h * h / (KerbinMu * r)) - 1.0;
            var eSin = vr * h / KerbinMu;
            var ecc = Math.Sqrt((eCos * eCos) + (eSin * eSin));
            var nu = Math.Atan2(eSin, eCos);
            var eccentric = 2.0 * Math.Atan2(Math.Sqrt(1.0 - ecc) * Math.Sin(nu / 2.0), Math.Sqrt(1.0 + ecc) * Math.Cos(nu / 2.0));
            return new OrbitElements(sma, ecc, 0.0, 0.0, longitude - nu, eccentric - (ecc * Math.Sin(eccentric)), ut, KerbinMu);
        }

        private static IReadOnlyDictionary<string, ContactPlanRequest> Round(CraftState air, int centres, out object[] live)
        {
            var heard = Relays.Append(air).ToArray();
            live = heard.Select(h => (object)h.Motion).ToArray();
            return Enumerable.Range(0, centres).ToDictionary(
                c => "centre:" + c, c => ReckonedPlan.Request(heard, Ground, air.CapturedUt, ContactPlanSchedule.HorizonSeconds));
        }

        private static void Mix(ref ulong hash, double? value)
        {
            var bits = value == null ? 0x7ff8dead00000001UL : (ulong)BitConverter.DoubleToInt64Bits(value.Value);
            hash = (hash ^ bits) * 1099511628211UL;
            hash ^= hash >> 29;
        }

        private static ulong Print(ContactPlan plan, ulong hash)
        {
            Mix(ref hash, plan.FromUt);
            Mix(ref hash, plan.HorizonUt);
            Mix(ref hash, plan.StepSeconds);
            foreach (var pair in plan.Pairs)
            {
                Mix(ref hash, pair.HorizonUt);
                foreach (var w in pair.Windows.Concat(pair.NotKnown))
                {
                    Mix(ref hash, w.OpenUt);
                    Mix(ref hash, w.CloseUt);
                }
                for (var ut = plan.FromUt; ut <= pair.HorizonUt; ut += plan.StepSeconds)
                {
                    Mix(ref hash, pair.SeparationAt(ut));
                }
            }
            return hash;
        }

        /// <summary>
        /// Positions solved the plain way: each body's path to its root listed
        /// afresh, and every link on the way between the two summed in order.
        /// </summary>
        private sealed class ListedPaths : IPropagationProvider, IBodyOrientationProvider
        {
            private readonly KeplerProvider _kepler = new KeplerProvider(Bodies);

            public string ProviderId => _kepler.ProviderId;

            public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut)
            {
                var body = target.Kind == PropagationTargetKind.Body;
                var up = BodyHierarchy.AncestorsOf(frame.CentreBodyIndex, Bodies)!;
                var down = BodyHierarchy.AncestorsOf(body ? target.BodyIndex : target.ParentBodyIndex, Bodies)!;
                var position = new Vector3d(0.0, 0.0, 0.0);
                var velocity = new Vector3d(0.0, 0.0, 0.0);
                foreach (var index in up.Where(i => !down.Contains(i)))
                {
                    var step = KeplerProvider.StateFrom(Bodies[index].Orbit!.Value, ut);
                    position = position - step.Position;
                    velocity = velocity - step.Velocity;
                }
                foreach (var index in down.Where(i => !up.Contains(i)).Reverse())
                {
                    var step = KeplerProvider.StateFrom(Bodies[index].Orbit!.Value, ut);
                    position = position + step.Position;
                    velocity = velocity + step.Velocity;
                }
                if (body)
                {
                    return new StateVector(position, velocity);
                }
                var own = KeplerProvider.StateFrom(target.Osculating!.Value, ut);
                return new StateVector(position + own.Position, velocity + own.Velocity);
            }

            public void SolveMany(PropagationTarget target, PropagationFrame frame, IReadOnlyList<double> uts, StateVector[] into)
            {
                for (var i = 0; i < uts.Count; i++)
                {
                    into[i] = Solve(target, frame, uts[i]);
                }
            }

            public double? CharacteristicCycleSeconds(PropagationTarget target) => _kepler.CharacteristicCycleSeconds(target);

            public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt) => true;

            public RadiusExtremes? RadiusExtremesOf(PropagationTarget target) => _kepler.RadiusExtremesOf(target);

            public ClosestApproach? SolveClosestApproach(PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double fromUt, double toUt) =>
                _kepler.SolveClosestApproach(subject, other, frame, fromUt, toUt);

            public Rotation? BodyOrientation(int bodyIndex, double ut) => ((IBodyOrientationProvider)_kepler).BodyOrientation(bodyIndex, ut);
        }

        private const int EveryNthCapture = 10;
        private const int Centres = 9;

        private static ContactPlanRequest Plain(ContactPlanRequest request) => new ContactPlanRequest(
            request.Nodes, request.Pairs, new ListedPaths(), request.FrameBodyIndex, request.FromUt, request.HorizonSeconds, request.Unsettled);

        /// <summary>One request a centre, each a second further behind on the flying craft and holding its own reading of every other.</summary>
        private static Dictionary<string, ContactPlanRequest> NewsApart(IReadOnlyList<CraftState> flight, int at, out object[] live)
        {
            var heard = Enumerable.Range(0, Centres).Select(c => Relays
                .Select(r => CraftState.Orbiting(r.Id, c, r.BodyIndex, Later(r.Orbit!.Value, c), null, null, true, LinksOf(r.Id)))
                .Append(flight[at - c]).ToArray()).ToArray();
            live = heard.SelectMany(h => h).Select(h => (object)h.Motion).ToArray();
            return Enumerable.Range(0, Centres).ToDictionary(
                c => "centre:" + c, c => ReckonedPlan.Request(heard[c], Ground, flight[at].CapturedUt, ContactPlanSchedule.HorizonSeconds));
        }

        private static OrbitElements Later(OrbitElements orbit, double seconds) => new OrbitElements(
            orbit.Sma, orbit.Ecc, orbit.Inc, orbit.Lan, orbit.ArgPe,
            orbit.MeanAnomalyAtEpoch + (seconds * Math.Sqrt(orbit.Mu / (orbit.Sma * orbit.Sma * orbit.Sma))), orbit.Epoch + seconds, orbit.Mu);

        private static ContactPlan PlannedBy(ContactPlanRunner runner, ContactPlanRequest request, object[] live)
        {
            runner.Offer(new Dictionary<string, ContactPlanRequest> { ["centre"] = request }, live, ex => throw ex, inline: true);
            Assert.True(runner.TryTake(out var plans));
            return plans!["centre"];
        }

        /// <summary>From the top of the air to the ground, and from the pad to space, each replan is the plan the plain way of solving gives, to the last bit.</summary>
        [Theory]
        [InlineData("descent")]
        [InlineData("ascent")]
        public void EveryReplanOfAFlightIsTheSameToTheLastBitAsOneFromPathsListedAfresh(string which)
        {
            var flight = which == "descent" ? Descent() : Ascent();
            var runner = new ContactPlanRunner();
            var plainRunner = new ContactPlanRunner();
            for (var i = 0; i < flight.Count; i += EveryNthCapture)
            {
                var request = Round(flight[i], 1, out var live).Values.Single();

                var plan = PlannedBy(runner, request, live);
                var expected = PlannedBy(plainRunner, Plain(request), live);

                Assert.Equal(51, plan.Pairs.Count);
                Assert.Contains(plan.Pairs, p => p.Windows.Count > 1);
                Assert.Equal(Print(expected, 1UL), Print(plan, 1UL));
            }
        }

        /// <summary>
        /// What a finished plan holds is a few megabytes. Lists or enumerators made
        /// for each position or margin take a replan to 9 and more.
        /// </summary>
        [Theory]
        [InlineData("descent")]
        [InlineData("ascent")]
        public void AReplanLeavesLittleMoreThanThePlanItself(string which)
        {
            var flight = which == "descent" ? Descent() : Ascent();
            var runner = new ContactPlanRunner();
            long bytes = 0;
            var replans = 0;
            for (var i = 0; i < flight.Count; i += EveryNthCapture)
            {
                var request = Round(flight[i], 1, out var live).Values.Single();
                var before = GC.GetAllocatedBytesForCurrentThread();
                PlannedBy(runner, request, live);
                if (i > 0)
                {
                    bytes += GC.GetAllocatedBytesForCurrentThread() - before;
                    replans++;
                }
            }
            var each = bytes / 1e6 / replans;
            Assert.True(each < 4.0, which + " allocated " + each.ToString("F1") + " MB a replan");
        }

        /// <summary>The same flight with nine centres that each heard of every craft at a different time.</summary>
        [Theory]
        [InlineData("descent")]
        [InlineData("ascent")]
        public void NineCentresWithDifferentNewsGetTheSamePlansToTheLastBit(string which)
        {
            var flight = which == "descent" ? Descent() : Ascent();
            var runner = new ContactPlanRunner();
            for (var i = Centres; i < flight.Count; i += 5 * EveryNthCapture)
            {
                var round = NewsApart(flight, i, out var live);
                runner.Offer(round, live, ex => throw ex, inline: true);
                Assert.True(runner.TryTake(out var plans));

                var prints = new HashSet<ulong>();
                foreach (var asked in round)
                {
                    var plan = plans![asked.Key];
                    var expected = PlannedBy(new ContactPlanRunner(), Plain(asked.Value), live);
                    Assert.All(new[] { "vessel:mun", "vessel:duna" }, craft =>
                        Assert.Contains(plan.Pairs, p => (p.A == craft || p.B == craft) && p.Windows.Count > 0));
                    Assert.Equal(Print(expected, 1UL), Print(plan, 1UL));
                    prints.Add(Print(plan, 1UL));
                }
                Assert.Equal(Centres, prints.Count);
            }
        }

        /// <summary>Every body, and a craft round each, seen from every other: solved on several threads at once, each is the plain sum of the links between, to the last bit.</summary>
        [Fact]
        public void PositionsSolvedOnSeveralThreadsAtOnceAreThePlainSumsToTheLastBit()
        {
            var kepler = new KeplerProvider(Bodies);
            var plain = new ListedPaths();
            var craft = new OrbitElements(9.0e8, 0.1, 0.2, 0.3, 0.4, 0.5, 0.0, KerbinMu);
            Parallel.For(0, 8 * Bodies.Length, turn =>
            {
                var from = PropagationFrame.CentredOn(turn % Bodies.Length);
                for (var to = 0; to < Bodies.Length; to++)
                {
                    foreach (var target in new[] { PropagationTarget.Body(to), PropagationTarget.Vessel("craft", to, craft) })
                    {
                        var ut = 1_000.0 * turn;
                        var (want, got) = (plain.Solve(target, from, ut), kepler.Solve(target, from, ut));
                        Assert.Equal(Bits(want.Position), Bits(got.Position));
                        Assert.Equal(Bits(want.Velocity), Bits(got.Velocity));
                    }
                }
            });
        }

        private static (long, long, long) Bits(Vector3d v) =>
            (BitConverter.DoubleToInt64Bits(v.X), BitConverter.DoubleToInt64Bits(v.Y), BitConverter.DoubleToInt64Bits(v.Z));
    }
}
