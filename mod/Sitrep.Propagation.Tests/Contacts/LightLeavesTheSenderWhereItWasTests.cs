using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Propagation;
using Sitrep.Propagation.Contacts;
using Sitrep.Propagation.Visibility;
using Xunit;
using Xunit.Abstractions;

namespace Sitrep.Propagation.Tests.Contacts
{
    /// <summary>
    /// A hop's light goes from where its sender was when it left to where its
    /// receiver is when it lands, both ways across a pair, as seen from the body the
    /// two ends share.
    /// </summary>
    public class LightLeavesTheSenderWhereItWasTests
    {
        private const double C = PairPlan.SpeedOfLight;
        private const double KerbinRadius = 600_000.0;
        private const double KerbinMu = 3.5316e12;
        private const double SunMu = 1.1723328e18;
        private const double Day = 21_549.425;
        private const double Step = 2.0;
        private const string Ground = "ground:ksc", Low = "vessel:low", AtMun = "vessel:mun", AtDuna = "vessel:duna";

        private readonly ITestOutputHelper _output;

        public LightLeavesTheSenderWhereItWasTests(ITestOutputHelper output) => _output = output;

        private static int SharedBy(string peer) => peer == AtDuna ? 0 : 1;

        private static ContactPlan Plan(double dunaAnomaly, string peer)
        {
            var system = new KeplerProvider(new[]
            {
                new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
                new SystemBody(0, new OrbitElements(13_599_840_256.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, SunMu), Day, 0.0),
                new SystemBody(1, new OrbitElements(12_000_000.0, 0.0, 0.0, 0.0, 0.0, 1.7, 0.0, KerbinMu)),
                new SystemBody(0, new OrbitElements(20_726_155_264.0, 0.051, 0.06, 135.5, 0.0, dunaAnomaly, 0.0, SunMu)),
            });
            PlanNode Craft(string id, int body, double radius, double mu) =>
                PlanNode.Orbiting(id, PropagationTarget.Vessel(id, body, new OrbitElements(radius, 0.0, 0.0, 0.0, 0.0, 0.4, 0.0, mu)));
            var nodes = new[]
            {
                PlanNode.OnSurface(Ground, 1, RotatingGroundStation.FromLatitudeLongitude(0.0, 10.0, 0.0, Day, KerbinRadius, 0.0)),
                Craft(Low, 1, KerbinRadius + 100_000.0, KerbinMu),
                Craft(AtMun, 2, 260_000.0, 6.5138398e10),
                Craft(AtDuna, 3, 420_000.0, 3.0136321e11),
            };
            var pair = new PlanPair(Ground, peer, new OccludingBody[0], null, sharedBodyIndex: SharedBy(peer));
            return ContactPlanner.Plan(nodes, new[] { pair }, system, 0, 0.0, 600.0, Step, 0.05);
        }

        /// <summary>The delay solved from the nodes' own places, the sender's at <paramref name="leave"/> or at the landing.</summary>
        private static double Solved(ContactPlan plan, string from, string to, double leave, double lightFactor, bool senderAtLanding)
        {
            var shared = SharedBy(from == Ground ? to : from);
            Vector3d Seen(string id, double ut) => plan.Positions!.NodeAt(id, ut)!.Value - plan.Positions.BodyAt(shared, ut);
            var light = 0.0;
            for (var i = 0; i < 8; i++)
            {
                var sender = Seen(from, senderAtLanding ? leave + light : leave);
                light = (Seen(to, leave + light) - sender).Magnitude() / C * lightFactor;
            }
            return light;
        }

        [Theory]
        [InlineData(Low, 1.0, 5e-9)]
        [InlineData(AtMun, 1.0, 2e-8)]
        [InlineData(AtMun, 30.0, 2e-5)]
        [InlineData(AtDuna, 1.0, 1e-4)]
        [InlineData(AtDuna, 3.0, 1e-3)]
        public void EachWayAcrossAPairIsFromWhereTheSenderWas(string peer, double lightFactor, double movesBy)
        {
            var moved = 0.0;
            var phases = peer == AtDuna ? 12 : 1;
            for (var phase = 0; phase < phases; phase++)
            {
                var plan = Plan(phase * 2.0 * Math.PI / phases, peer);
                foreach (var (from, to) in new[] { (Ground, peer), (peer, Ground) })
                {
                    for (var leave = 1.0; leave < 200.0; leave += 37.3)
                    {
                        var hop = ContactRouter.FirstAdmissibleHop(plan, plan.Pairs[0], from, to, leave, null, lightFactor)!;
                        var truth = Solved(plan, from, to, leave, lightFactor, senderAtLanding: false);

                        // Places drawn straight between grid points are a few metres out on the tightest orbit.
                        Assert.InRange((hop.ArriveUt - leave) - truth, -6e-8 * lightFactor, 6e-8 * lightFactor);
                        Assert.Equal((hop.ArriveUt - leave) * C / lightFactor, hop.DistanceMeters, 1.0);
                        moved = Math.Max(moved, Math.Abs(truth - Solved(plan, from, to, leave, lightFactor, senderAtLanding: true)));
                    }
                }
            }
            _output.WriteLine(peer + " at light factor " + lightFactor + ": the sender's own movement is worth up to " + moved.ToString("E2") + " s");
            Assert.True(moved > movesBy, "the sender's movement was worth " + moved + " s");
        }

        /// <summary>
        /// Light slowed below the speed a planet goes round its star still crosses
        /// between two ends of that planet, and is not left behind by it.
        /// </summary>
        [Fact]
        public void LightSlowerThanThePlanetGoesStillReachesACraftInItsOrbit()
        {
            const double lightFactor = 64_000.0;
            var plan = Plan(0.0, Low);
            var hop = ContactRouter.FirstAdmissibleHop(plan, plan.Pairs[0], Ground, Low, 1.0, null, lightFactor)!;
            var apart = plan.Pairs[0].SeparationAt(1.0)!.Value / C * lightFactor;

            Assert.InRange(hop.ArriveUt - 1.0, 0.3 * apart, 3.0 * apart);
        }

        [Fact]
        public void APairPlannedWithoutPlacesIsMeasuredBetweenItsEndsAtTheLanding()
        {
            var pair = new PairPlan(Ground, Low, 100.0, new[] { new ContactWindow(null, null) }, 0.0, 50.0, new[] { C, 2 * C, 3 * C });

            Assert.Equal(pair.SeparationAt(20.0), pair.LightPath(true, 10.0, 20.0));
        }
    }
}
