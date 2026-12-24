using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using Sitrep.Contract;
using Sitrep.Core;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// When a craft's link is said into its lane: a lane that said too little shows
    /// a switch the link a craft had long ago, and one that said every tick floods
    /// the record, so the rule is checked here rather than on a screen.
    /// </summary>
    public class CommsLinkLaneScopeTests
    {
        private static Dictionary<string, (bool Connected, double Ut)> Said() =>
            new Dictionary<string, (bool Connected, double Ut)>();

        [Fact]
        public void ALaneRepeatsAStandingLinkAsOftenAsTheChannelDoes()
        {
            var link = new CommsCoreUplink().Manifest.Channels.Single(c => c.Topic == CommsCoreUplink.LinkTopic);

            Assert.Equal(link.Emission.KeyframeIntervalUt, CommsLinkLaneScope.KeyframeUt);
        }

        [Fact]
        public void TheFirstReadingOfACraftIsSaid()
        {
            Assert.True(CommsLinkLaneScope.Due(Said(), "a", connected: true, timed: true, ut: 100.0));
        }

        [Fact]
        public void AStandingLinkIsNotSaidAgainInsideTheKeyframeInterval()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0);

            Assert.False(CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0 + CommsLinkLaneScope.KeyframeUt - 1.0));
            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0 + CommsLinkLaneScope.KeyframeUt));
        }

        [Fact]
        public void AChangeIsSaidAtOnce()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0);

            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: false, timed: true, ut: 101.0));
            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 102.0));
        }

        /// <summary>A report no delay is known for reaches no centre, so it is owed until one is.</summary>
        [Fact]
        public void AConnectedCraftIsNotSaidUntilItsDelayIsKnown()
        {
            var said = Said();

            Assert.False(CommsLinkLaneScope.Due(said, "a", connected: true, timed: false, ut: 100.0));
            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.2));
        }

        [Fact]
        public void ALostLinkIsSaidWithNoDelayToMeasure()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0);

            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: false, timed: false, ut: 101.0));
        }

        [Fact]
        public void EachCraftIsTimedOnItsOwn()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0);

            Assert.True(CommsLinkLaneScope.Due(said, "b", connected: true, timed: true, ut: 101.0));
        }

        [Fact]
        public void AReadingOnATimelineALoadWentBackToIsSaid()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 500.0);

            Assert.True(CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0));
        }

        [Fact]
        public void ACraftThatHasGoneIsForgotten()
        {
            var said = Said();
            CommsLinkLaneScope.Due(said, "a", connected: true, timed: true, ut: 100.0);
            CommsLinkLaneScope.Due(said, "b", connected: true, timed: true, ut: 100.0);

            CommsLinkLaneScope.ForgetGone(said, new HashSet<string> { "b" });

            Assert.Equal(new[] { "b" }, said.Keys);
        }

        /// <summary>A report is sent under the delay the engine holds when it is said, so the delay is written first.</summary>
        [Fact]
        public void ACraftsDelayIsToldBeforeItsLink()
        {
            var host = DispatchProxy.Create<ILaneHost, CallRecorder>();
            var feed = new CommsLinkLaneFeed(new CraftLinkReports());
            feed.RegisterInto(host, host);
            var calls = ((CallRecorder)(object)host).Calls;
            calls.Clear();

            feed.HandleOnCourier(new CommsLinkLaneFeed.LinkReads(100.0, new List<CommsLinkLaneFeed.LinkRead>
            {
                new CommsLinkLaneFeed.LinkRead("a", true, 63.0, new Journey(new[] { new Hop(63.0) })),
                new CommsLinkLaneFeed.LinkRead("b", false, null, null),
            }));

            Assert.Equal(
                new[] { "SetVesselDelay a", "SetVesselJourney a", "PublishFor a", "PublishFor b" },
                calls);
        }

        public interface ILaneHost : IUplinkHost, IVesselJourneyWriter, IChannelPublisher, ICraftReadingPublisher
        {
        }

        public class CallRecorder : DispatchProxy
        {
            internal List<string> Calls { get; } = new List<string>();

            protected override object? Invoke(MethodInfo? method, object?[]? args)
            {
                Calls.Add(method!.Name + " " + args![0]);
                return null;
            }
        }
    }
}
