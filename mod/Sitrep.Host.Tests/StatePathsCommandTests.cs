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
            var reply = ChannelEngine.StatePathsFrom(provider, new StatePathsRequest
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

        [Fact]
        public void TheReplyNamesTheProviderThatAnswered()
        {
            var provider = new AnsweringProvider();
            var reply = ChannelEngine.StatePathsFrom(provider, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 400.0) },
            });

            Assert.Equal(provider.ProviderId, reply.ProviderId);
            Assert.False(string.IsNullOrEmpty(reply.ProviderId));
        }

        [Fact]
        public void TheReplyNamesNoProviderWhenNoneIsElected()
        {
            var reply = ChannelEngine.StatePathsFrom(null, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 400.0) },
            });

            Assert.Null(reply.ProviderId);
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
            var reply = ChannelEngine.StatePathsFrom(provider, new StatePathsRequest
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
            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { about, own },
                MaxPoints = 4,
            });

            Assert.False(reply.Paths[0].Solved);
            Assert.False(string.IsNullOrEmpty(reply.Paths[0].Refusal));
            Assert.True(reply.Paths[1].Solved, reply.Paths[1].Refusal);
        }

        [Fact]
        public void ASpacedSeedIsAnsweredAtInstantsFromItsStartToItsEnd()
        {
            var seed = Seed(100.0, 1_100.0);
            seed.FromUt = 300.0;
            seed.Spacing = PathSpacing.EvenAnomaly;
            seed.Vy = 2600.0;

            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { seed },
                MaxPoints = 9,
                Certification = PropagationCertification.Unbounded,
            });

            var path = reply.Paths.Single();
            Assert.True(path.Solved, path.Refusal);
            Assert.Equal(9, path.States.Count);
            Assert.Equal(300.0, path.States.First().Ut);
            Assert.Equal(1_100.0, path.States.Last().Ut);
        }

        [Fact]
        public void AProviderThatCannotAnswerAtInstantsGivesItsOwnPointsFromTheStartOn()
        {
            var seed = Seed(100.0, 1_100.0);
            seed.FromUt = 650.0;
            seed.Spacing = PathSpacing.EvenAnomaly;

            var reply = ChannelEngine.StatePathsFrom(new OwnPointsProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { seed },
                MaxPoints = 11,
                Certification = PropagationCertification.Unbounded,
            });

            var path = reply.Paths.Single();
            Assert.True(path.Solved, path.Refusal);
            /* A start between two of the provider's points is covered by the point before it, and nothing earlier is sent. */
            Assert.True(path.States[0].Ut <= 650.0, $"the first point is at {path.States[0].Ut}, after the start");
            Assert.All(path.States.Skip(1), state => Assert.True(state.Ut > 650.0, $"a point at {state.Ut}"));
            Assert.Equal(1_100.0, path.States.Last().Ut);
        }

        [Theory]
        [InlineData(50.0)]
        [InlineData(1_100.0)]
        public void APathWhosePointsWouldStartOutsideItIsRefused(double fromUt)
        {
            var seed = Seed(100.0, 1_100.0);
            seed.FromUt = fromUt;

            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { seed },
                MaxPoints = 4,
            });

            Assert.False(reply.Paths.Single().Solved);
            Assert.False(string.IsNullOrEmpty(reply.Paths.Single().Refusal));
        }

        /// <summary>A provider that answers from a given state with its own points, and not at instants.</summary>
        private sealed class OwnPointsProvider : IPropagationProvider, IPropagationFromState
        {
            private readonly KeplerProvider _conics = new KeplerProvider();

            public string ProviderId => "own-points";
            public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut) => _conics.Solve(target, frame, ut);
            public void SolveMany(PropagationTarget target, PropagationFrame frame, IReadOnlyList<double> uts, StateVector[] into) => _conics.SolveMany(target, frame, uts, into);
            public double? CharacteristicCycleSeconds(PropagationTarget target) => _conics.CharacteristicCycleSeconds(target);
            public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt) => _conics.CanPropagate(target, frame, fromUt, toUt);
            public RadiusExtremes? RadiusExtremesOf(PropagationTarget target) => _conics.RadiusExtremesOf(target);
            public ClosestApproach? SolveClosestApproach(PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double fromUt, double toUt) => _conics.SolveClosestApproach(subject, other, frame, fromUt, toUt);
            public PropagatedPath PropagateFromState(PropagationSeed seed, double toUt, int maxPoints, PropagationCertification certification) =>
                _conics.PropagateFromState(seed, toUt, maxPoints, certification);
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

            var flown = ChannelEngine.StatePathsFrom(provider, new StatePathsRequest { Seeds = new List<StateSeed> { burning } });
            var refused = ChannelEngine.StatePathsFrom(new NoThrustProvider(), new StatePathsRequest { Seeds = new List<StateSeed> { burning } });

            Assert.Equal(new[] { 2 }, provider.WindowCounts);
            Assert.True(flown.Paths.Single().Solved, flown.Paths.Single().Refusal);
            Assert.False(refused.Paths.Single().Solved);
            Assert.Equal("The game cannot fly a burn.", refused.Paths.Single().Refusal);
        }

        [Fact]
        public void ARefusalNamesWhateverWorksOutTheOrbits()
        {
            var burning = Seed(100.0, 104.0);
            burning.Burn = new List<ThrustWindow>
            {
                new ThrustWindow { Ut = 100.0, ForceY = 60.0, Mass = 4.0, MassFlow = 17.0 },
            };

            var refused = ChannelEngine.StatePathsFrom(
                new NoThrustProvider(),
                new StatePathsRequest { Seeds = new List<StateSeed> { burning } },
                "Orbit Lab");

            Assert.Equal("Orbit Lab cannot fly a burn.", refused.Paths.Single().Refusal);
        }

        [Fact]
        public void WithNoProviderEverySeedIsRefused()
        {
            var reply = ChannelEngine.StatePathsFrom(null, new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 400.0) },
            });

            Assert.False(reply.Paths.Single().Solved);
            Assert.False(string.IsNullOrEmpty(reply.Paths.Single().Refusal));
        }

        [Fact]
        public void ASeedWithNoBodyOrNoTimeToRunIsRefusedAndTheRestAnswered()
        {
            var reply = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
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
        [Fact]
        public void APathReadAStretchAtATimeIsTheWholePathsOwnPoints()
        {
            var whole = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 9_100.0) },
                MaxPoints = 50,
            }).Paths.Single().States;

            StateSeed Stretch(int? first, int? last)
            {
                var seed = Seed(100.0, 9_100.0);
                seed.FirstPoint = first;
                seed.LastPoint = last;
                return seed;
            }
            var stretches = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Stretch(null, 9), Stretch(10, 29), Stretch(30, 99), Stretch(60, null) },
                MaxPoints = 50,
            }).Paths;

            Assert.Equal(50, whole.Count);
            var joined = stretches.Take(3).SelectMany(p => p.States).ToList();
            Assert.Equal(whole.Select(Point), joined.Select(Point));
            Assert.Equal(new[] { 10, 20, 20, 0 }, stretches.Select(p => p.States.Count));
            Assert.All(stretches, p => Assert.Equal(9_100.0, p.ReachedUt));
        }

        /// <summary>The stock solver, counting each whole path it is asked to work out.</summary>
        private sealed class CountingKepler : KeplerProvider, IPropagationFromState
        {
            public int Paths { get; private set; }

            PropagatedPath IPropagationFromState.PropagateFromState(
                PropagationSeed seed, double toUt, int maxPoints, PropagationCertification certification)
            {
                Paths++;
                return base.PropagateFromState(seed, toUt, maxPoints, certification);
            }
        }

        [Fact]
        public void WindowsOfOnePathInOneRequestCostOnePathAndGiveEachWindowAsAskedAlone()
        {
            StateSeed Stretch(double toUt, int? first, int? last)
            {
                var seed = Seed(100.0, toUt);
                seed.FirstPoint = first;
                seed.LastPoint = last;
                return seed;
            }
            var asked = new List<StateSeed>
            {
                Stretch(9_100.0, null, 9),
                Stretch(9_100.0, 10, 29),
                Stretch(5_000.0, 0, 9),
                Stretch(9_100.0, 30, 99),
                Stretch(9_100.0, 60, null),
            };
            var provider = new CountingKepler();
            var together = ChannelEngine.StatePathsFrom(provider, new StatePathsRequest { Seeds = asked, MaxPoints = 50 }).Paths;
            var alone = asked
                .Select(seed => ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
                {
                    Seeds = new List<StateSeed> { seed },
                    MaxPoints = 50,
                }).Paths.Single())
                .ToList();

            Assert.Equal(2, provider.Paths);
            Assert.Equal(alone.Count, together.Count);
            for (var i = 0; i < alone.Count; i++)
            {
                Assert.Equal(alone[i].States.Select(Point), together[i].States.Select(Point));
                Assert.Equal(alone[i].ReachedUt, together[i].ReachedUt);
            }
            Assert.Equal(new[] { 10, 20, 10, 20, 0 }, together.Select(p => p.States.Count));
        }

        private static PropagatedPath InStretches(params int[] ends)
        {
            var seed = Seed(100.0, 9_100.0);
            seed.Stretches = ends.ToList();
            return ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { seed },
                MaxPoints = 50,
            }).Paths.Single();
        }

        [Fact]
        public void OneSeedsStretchesComeBackOneAfterAnotherAsTheWholePathsOwnPoints()
        {
            var whole = ChannelEngine.StatePathsFrom(new KeplerProvider(), new StatePathsRequest
            {
                Seeds = new List<StateSeed> { Seed(100.0, 9_100.0) },
                MaxPoints = 50,
            }).Paths.Single().States;

            var path = InStretches(3, 6, 20, 20, 45, 49);

            Assert.True(path.Solved, path.Refusal);
            Assert.Equal(
                whole.Skip(3).Take(4).Concat(whole.Skip(20).Take(1)).Concat(whole.Skip(45)).Select(Point),
                path.States.Select(Point));
        }

        [Fact]
        public void AStretchPastThePathsEndLeavesOffThePointsItDoesNotHave()
        {
            Assert.Equal(4, InStretches(0, 1, 48, 60, 70, 80).States.Count);
        }

        [Theory]
        [InlineData(3)]
        [InlineData(6, 3)]
        [InlineData(3, 6, 6, 9)]
        [InlineData(-1, 4)]
        public void StretchesThatAreNotRisingPairsAreRefused(params int[] ends)
        {
            var path = InStretches(ends);

            Assert.False(path.Solved);
            Assert.False(string.IsNullOrEmpty(path.Refusal));
        }

        private static (double, double, double, double, double, double, double) Point(BodyState s) =>
            (s.Ut, s.X, s.Y, s.Z, s.Vx, s.Vy, s.Vz);
    }
}
