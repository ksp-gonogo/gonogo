using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// <c>system.trajectory.fromState</c>: a path from each state the caller gives,
    /// from the elected provider, one for each seed in the order asked.
    /// </summary>
    public class StatePathsCommandTests
    {
        private const double Mu = 3.5316e12;

        private static StateSeed Seed(double ut, double toUt) => new StateSeed
        {
            BodyIndex = 1,
            Mu = Mu,
            Ut = ut,
            ToUt = toUt,
            X = 700_000.0,
            Vy = 2246.0,
        };

        /// <summary>A provider that answers from a given state, recording each seed it was asked from.</summary>
        private sealed class AnsweringProvider : KeplerProvider, IPropagationFromState
        {
            public List<PropagationSeed> Seeds { get; } = new List<PropagationSeed>();

            PropagatedPath IPropagationFromState.PropagateFromState(
                PropagationSeed seed, double toUt, int maxPoints, PropagationCertification certification)
            {
                Seeds.Add(seed);
                return new PropagatedPath { Solved = true, Kind = TrajectoryKind.Integrated, ReachedUt = toUt };
            }
        }

        [Fact]
        public void TheCommandIsDeclaredAndCannotNameAVantage()
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0");
            Assert.True(engine.RecognisesCommandForTests(ChannelEngine.StatePathsCommand));
            var named = typeof(StatePathsRequest).GetProperties().Select(p => p.Name).ToArray();
            Assert.DoesNotContain("Vantage", named);
        }

        [Fact]
        public void EachSeedIsAskedOfTheElectedProviderInTheOrderGiven()
        {
            var provider = new AnsweringProvider();
            var reply = ChannelEngine.StatePathsFrom(provider, true, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 400.0), Seed(200.0, 900.0) },
            });

            Assert.Equal(2, reply.Paths.Count);
            Assert.All(reply.Paths, p => Assert.Equal(TrajectoryKind.Integrated, p.Kind));
            Assert.Equal(new[] { 100.0, 200.0 }, provider.Seeds.Select(s => s.Ut));
            Assert.Equal(new[] { 400.0, 900.0 }, reply.Paths.Select(p => p.ReachedUt!.Value));
            Assert.Equal(700_000.0, provider.Seeds[0].State.Position.X);
            Assert.Equal(1, provider.Seeds[0].ParentBodyIndex);
        }

        /// <summary>A provider that also answers about another body, recording the body each ask names.</summary>
        private sealed class AboutProvider : KeplerProvider, IPropagationFromStateAbout
        {
            public List<int> Centres { get; } = new List<int>();

            PropagatedPath IPropagationFromStateAbout.PropagateFromState(
                PropagationSeed seed, int centreBodyIndex, double toUt, int maxPoints, PropagationCertification certification)
            {
                Centres.Add(centreBodyIndex);
                return new PropagatedPath
                {
                    Solved = true,
                    Kind = TrajectoryKind.Integrated,
                    CentreBodyIndex = centreBodyIndex,
                    ReachedUt = toUt,
                };
            }
        }

        [Fact]
        public void AProviderThatAnswersAboutABodyIsAskedEverySeedThatWaySoItCanTakeThemTogether()
        {
            var provider = new AboutProvider();
            var about = Seed(100.0, 400.0);
            about.CentreBodyIndex = 2;
            var reply = ChannelEngine.StatePathsFrom(provider, true, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { about, Seed(100.0, 400.0) },
            });

            Assert.Equal(new[] { 2, 1 }, provider.Centres);
            Assert.Equal(2, reply.Paths[0].CentreBodyIndex);
            Assert.True(reply.Paths[1].Solved, reply.Paths[1].Refusal);
        }

        [Fact]
        public void AProviderThatCannotAnswerAboutAnotherBodyRefusesThatSeedAlone()
        {
            var about = Seed(100.0, 400.0);
            about.CentreBodyIndex = 2;
            var own = Seed(100.0, 400.0);
            own.CentreBodyIndex = 1;
            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), false, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { about, own },
                MaxPoints = 4,
            });

            Assert.False(reply.Paths[0].Solved);
            Assert.False(string.IsNullOrEmpty(reply.Paths[0].Refusal));
            Assert.True(reply.Paths[1].Solved, reply.Paths[1].Refusal);
        }

        /// <summary>A provider that flies burns, recording the windows each one was asked with.</summary>
        private sealed class ThrustProvider : KeplerProvider, IPropagationUnderThrust
        {
            public List<int> WindowCounts { get; } = new List<int>();

            PropagatedPath IPropagationUnderThrust.PropagateUnderThrust(
                PropagationSeed seed, int centreBodyIndex, IReadOnlyList<ThrustWindow> burn, double toUt, int maxPoints)
            {
                WindowCounts.Add(burn.Count);
                return new PropagatedPath { Solved = true, Kind = TrajectoryKind.Integrated, CentreBodyIndex = centreBodyIndex, ReachedUt = toUt };
            }
        }

        /// <summary>A provider built before burns could be asked of one.</summary>
        private sealed class NoThrustProvider : IPropagationProvider
        {
            private readonly KeplerProvider _conics = new KeplerProvider();

            public string ProviderId => "no-thrust";
            public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut) => _conics.Solve(target, frame, ut);
            public void SolveMany(PropagationTarget target, PropagationFrame frame, IReadOnlyList<double> uts, StateVector[] into) => _conics.SolveMany(target, frame, uts, into);
            public double? CharacteristicCycleSeconds(PropagationTarget target) => _conics.CharacteristicCycleSeconds(target);
            public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt) => _conics.CanPropagate(target, frame, fromUt, toUt);
            public RadiusExtremes? RadiusExtremesOf(PropagationTarget target) => _conics.RadiusExtremesOf(target);
            public ClosestApproach? SolveClosestApproach(PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double fromUt, double toUt) => _conics.SolveClosestApproach(subject, other, frame, fromUt, toUt);
        }

        [Fact]
        public void ASeedWithABurnIsFlownByAProviderThatTakesThrustAndRefusedByOneThatDoesNot()
        {
            var burning = Seed(100.0, 104.0);
            burning.Burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 100.0, ForceY = 60.0, Mass = 4.0, MassFlow = 17.0 },
                new ThrustWindow { Ut = 102.0, ForceY = 60.0, Mass = 3.966, MassFlow = 17.0 },
            };
            var provider = new ThrustProvider();

            var flown = ChannelEngine.StatePathsFrom(provider, true, new StatePathsRequest { Seeds = new List<StateSeed> { burning } });
            var refused = ChannelEngine.StatePathsFrom(new NoThrustProvider(), false, new StatePathsRequest { Seeds = new List<StateSeed> { burning } });

            Assert.Equal(new[] { 2 }, provider.WindowCounts);
            Assert.True(flown.Paths.Single().Solved, flown.Paths.Single().Refusal);
            Assert.False(refused.Paths.Single().Solved);
            Assert.Equal("The elected propagation provider cannot fly a burn.", refused.Paths.Single().Refusal);
        }

        [Fact]
        public void WithNoProviderEverySeedIsRefused()
        {
            var reply = ChannelEngine.StatePathsFrom(null, false, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 400.0) },
            });

            Assert.False(reply.Paths.Single().Solved);
            Assert.False(string.IsNullOrEmpty(reply.Paths.Single().Refusal));
        }

        [Fact]
        public void ASeedWithNoBodyOrNoTimeToRunIsRefusedAndTheRestAnswered()
        {
            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), false, new StatePathsRequest
            {
                Seeds = new List<StateSeed>
                {
                    new StateSeed { BodyIndex = 1, Ut = 100.0, ToUt = 400.0 },
                    Seed(100.0, 50.0),
                    Seed(100.0, 400.0),
                },
                MaxPoints = 4,
            });

            Assert.False(reply.Paths[0].Solved);
            Assert.False(reply.Paths[1].Solved);
            Assert.True(reply.Paths[2].Solved, reply.Paths[2].Refusal);
            Assert.Equal(TrajectoryKind.Analytic, reply.Paths[2].Kind);
        }
    }
}
