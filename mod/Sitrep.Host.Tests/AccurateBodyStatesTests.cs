using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Propagation;
using Xunit;

namespace Sitrep.Host.Tests
{
    public class AccurateBodyStatesTests
    {
        private static BodyStatesRequest Ask() => new BodyStatesRequest
        {
            BodyIndex = 2,
            CentreBodyIndex = 1,
            Uts = new List<double> { 100.0, 200.0 },
            Certification = PropagationCertification.CertifiedOnly,
        };

        private sealed class Answering : KeplerProvider, IPropagationBodyStates
        {
            private readonly Func<PropagatedPath> _answer;

            public Answering(Func<PropagatedPath> answer) => _answer = answer;

            PropagatedPath IPropagationBodyStates.BodyStatesAt(int bodyIndex, int centreBodyIndex, IReadOnlyList<double> uts) =>
                _answer();
        }

        private static PropagatedPath TwoStates() => new PropagatedPath
        {
            Solved = true,
            Kind = TrajectoryKind.Integrated,
            CentreBodyIndex = 1,
            States = new List<BodyState> { new BodyState { Ut = 100.0, X = 1.0 }, new BodyState { Ut = 200.0, X = 2.0 } },
        };

        [Fact]
        public void TheProvidersOwnStatesAreTheAnswer()
        {
            var reply = ChannelEngine.AccurateBodyStates(new Answering(TwoStates), Ask());
            Assert.True(reply.Solved);
            Assert.Equal(new[] { 1.0, 2.0 }, new[] { reply.States[0].X, reply.States[1].X });
        }

        [Fact]
        public void AProviderStillWorkingSaysSo()
        {
            var reply = ChannelEngine.AccurateBodyStates(
                new Answering(() => PropagatedPath.Working("Catching up.")), Ask());
            Assert.False(reply.Solved);
            Assert.True(reply.StillWorking);
            Assert.Equal("Catching up.", reply.Refusal);

            var wire = ChannelEngine.ToWire(reply);
            Assert.Equal(true, wire["stillWorking"]);
        }

        [Fact]
        public void AProviderTooOldToPlaceTheBodiesNamesItsUplink()
        {
            var words = ChannelEngine.UpdateWordsFor(new UplinkManifest { Id = "principia", Name = "Principia", Version = "1.0.2" });
            Assert.Equal("Principia Uplink 1.0.2 cannot model this, please update.", words);

            var reply = ChannelEngine.AccurateBodyStates(new OnlyConics(), Ask(), words);
            Assert.False(reply.Solved);
            Assert.False(reply.StillWorking);
            Assert.Equal(words, reply.Refusal);
        }

        [Theory]
        [InlineData("", "1.0.2")]
        [InlineData("Principia", "")]
        public void AnUplinkWithNoNameOrNoVersionIsNotNamed(string name, string version)
        {
            Assert.Null(ChannelEngine.UpdateWordsFor(new UplinkManifest { Id = "principia", Name = name, Version = version }));
        }

        /* A provider from before body tables: the base interface and nothing more. */
        private sealed class OnlyConics : IPropagationProvider
        {
            private readonly IPropagationProvider _inner = new KeplerProvider();

            public string ProviderId => "test.only-conics";

            public StateVector Solve(PropagationTarget target, PropagationFrame frame, double ut) =>
                _inner.Solve(target, frame, ut);

            public void SolveMany(PropagationTarget target, PropagationFrame frame, IReadOnlyList<double> uts, StateVector[] into) =>
                _inner.SolveMany(target, frame, uts, into);

            public double? CharacteristicCycleSeconds(PropagationTarget target) => _inner.CharacteristicCycleSeconds(target);

            public RadiusExtremes? RadiusExtremesOf(PropagationTarget target) => _inner.RadiusExtremesOf(target);

            public bool CanPropagate(PropagationTarget target, PropagationFrame frame, double fromUt, double toUt) =>
                _inner.CanPropagate(target, frame, fromUt, toUt);

            public ClosestApproach? SolveClosestApproach(
                PropagationTarget subject, PropagationTarget other, PropagationFrame frame, double fromUt, double toUt) =>
                _inner.SolveClosestApproach(subject, other, frame, fromUt, toUt);
        }

        /* A provider that is not the stock one, answering from a given state with a path of its own. */
        private sealed class Elected : KeplerProvider, IPropagationFromState
        {
            public static readonly PropagatedPath Own = new PropagatedPath { Solved = true, Kind = TrajectoryKind.Analytic };

            public PropagationCertification? Asked { get; private set; }

            PropagatedPath IPropagationFromState.PropagateFromState(
                PropagationSeed seed, double toUt, int maxPoints, PropagationCertification certification)
            {
                Asked = certification;
                return Own;
            }
        }

        [Fact]
        public void AnAnalyticAskIsAnsweredByTheElectedProviderItself()
        {
            var elected = new Elected();
            var seed = new PropagationSeed(
                new StateVector(new Vector3d(700_000, 0, 0), new Vector3d(0, 2_200, 0)), 1, 0.0, 3.5316e12);
            var path = ChannelEngine.FromState(elected, true, seed, 600.0, 8, PropagationCertification.Unbounded);
            Assert.Same(Elected.Own, path);
            Assert.Equal(PropagationCertification.Unbounded, elected.Asked);
        }

        [Fact]
        public void APartialAnswerIsARefusal()
        {
            var partial = TwoStates();
            partial.States.RemoveAt(1);
            var reply = ChannelEngine.AccurateBodyStates(new Answering(() => partial), Ask());
            Assert.False(reply.Solved);
            Assert.Empty(reply.States);
        }
    }
}
