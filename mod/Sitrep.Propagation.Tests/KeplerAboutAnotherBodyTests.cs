using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Xunit;

namespace Sitrep.Propagation.Tests
{
    public class KeplerAboutAnotherBodyTests
    {
        private const double SunMu = 1.1723328e18;
        private const double KerbinMu = 3.5316e12;
        private const int Kerbin = 1, Mun = 2;
        private const double Ut = 1_000.0, ToUt = 4_600.0;

        private static OrbitElements Circular(double sma, double mu, double meanAnomaly) =>
            new OrbitElements(sma, 0.0, 0.0, 0.0, 0.0, meanAnomaly, 0.0, mu);

        private static IReadOnlyList<SystemBody> Bodies() => new[]
        {
            new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
            new SystemBody(0, Circular(13_599_840_256.0, SunMu, 3.14)),
            new SystemBody(Kerbin, Circular(12_000_000.0, KerbinMu, 1.7)),
        };

        private static PropagationSeed Seed() => new PropagationSeed(
            new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, 3_000.0, 0.0)),
            Kerbin,
            Ut,
            KerbinMu);

        [Fact]
        public void KeepsTheContractForAPathAboutAnotherBody()
        {
            PropagationFromStateAboutConformance.AssertPropagationFromStateAboutContract(
                new KeplerProvider(Bodies()), Seed(), Mun, ToUt);
        }

        [Fact]
        public void KeepsTheContractForABodyPlacedAboutAnother()
        {
            PropagationBodyStatesConformance.AssertPropagationBodyStatesContract(
                new KeplerProvider(Bodies()), Mun, Kerbin, new[] { 100.0, 200.0, 300.0 });
        }

        private sealed class ShortTable : IPropagationBodyStates
        {
            public PropagatedPath BodyStatesAt(int bodyIndex, int centreBodyIndex, IReadOnlyList<double> uts)
            {
                var path = new PropagatedPath { Solved = true, Kind = TrajectoryKind.Integrated, CentreBodyIndex = centreBodyIndex };
                path.States.Add(new BodyState { Ut = uts.Count > 0 ? uts[0] : 0.0, X = 1.0 });
                return path;
            }
        }

        [Fact]
        public void ATableThatSkipsAnInstantFailsTheContract()
        {
            Assert.ThrowsAny<Exception>(() =>
                PropagationBodyStatesConformance.AssertPropagationBodyStatesContract(
                    new ShortTable(), Mun, Kerbin, new[] { 100.0, 200.0 }));
        }

        [Fact]
        public void AnAskAboutTheSeedsOwnBodyIsTodaysAnswer()
        {
            var provider = new KeplerProvider(Bodies());
            var today = provider.PropagateFromState(Seed(), ToUt, 9, PropagationCertification.Unbounded);
            var about = ((IPropagationFromStateAbout)provider).PropagateFromState(
                Seed(), Kerbin, ToUt, 9, PropagationCertification.Unbounded);
            Assert.Equal(today.Kind, about.Kind);
            Assert.Equal(today.CentreBodyIndex, about.CentreBodyIndex);
            Assert.Equal(today.States.Count, about.States.Count);
            for (var i = 0; i < today.States.Count; i++)
            {
                Assert.Equal(today.States[i].Ut, about.States[i].Ut);
                Assert.Equal(today.States[i].X, about.States[i].X);
                Assert.Equal(today.States[i].Vy, about.States[i].Vy);
            }
        }

        [Fact]
        public void EachPointIsTheCraftLessTheBodyAtThatInstant()
        {
            var provider = new KeplerProvider(Bodies());
            var own = provider.PropagateFromState(Seed(), ToUt, 9, PropagationCertification.Unbounded);
            var about = ((IPropagationFromStateAbout)provider).PropagateFromState(
                Seed(), Mun, ToUt, 9, PropagationCertification.Unbounded);

            Assert.True(about.Solved);
            Assert.Equal(Mun, about.CentreBodyIndex);
            Assert.Equal(TrajectoryKind.Analytic, about.Kind);
            for (var i = 0; i < own.States.Count; i++)
            {
                var mun = provider.Solve(
                    PropagationTarget.Body(Mun), PropagationFrame.CentredOn(Kerbin), own.States[i].Ut);
                Assert.Equal(own.States[i].X - mun.Position.X, about.States[i].X, 6);
                Assert.Equal(own.States[i].Y - mun.Position.Y, about.States[i].Y, 6);
                Assert.Equal(own.States[i].Vx - mun.Velocity.X, about.States[i].Vx, 6);
            }
        }

        [Fact]
        public void WithNoBodyTableAPathAboutAnotherBodyIsRefused()
        {
            var about = ((IPropagationFromStateAbout)new KeplerProvider()).PropagateFromState(
                Seed(), Mun, ToUt, 9, PropagationCertification.Unbounded);
            Assert.False(about.Solved);
            Assert.False(string.IsNullOrEmpty(about.Refusal));
        }
    }
}
