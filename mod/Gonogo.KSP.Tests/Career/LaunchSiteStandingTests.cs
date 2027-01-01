using System;
using System.Collections.Generic;
using Gonogo.KSP.Career;
using Sitrep.Contract;
using Xunit;

namespace Gonogo.KSP.Tests.Career
{
    public class LaunchSiteStandingTests
    {
        private sealed class Provider : ILaunchSiteVehicles
        {
            private readonly Func<IReadOnlyList<LaunchSiteVehicle>?> _answer;

            public Provider(params LaunchSiteVehicle[] vehicles) => _answer = () => vehicles;

            public Provider(Func<IReadOnlyList<LaunchSiteVehicle>?> answer) => _answer = answer;

            public string ProviderId => "test";

            public IReadOnlyList<LaunchSiteVehicle>? Standing() => _answer();
        }

        private sealed class Limit : ILaunchSiteLimit
        {
            private readonly Func<IReadOnlyList<string>?> _answer;

            public Limit(params string[] names) => _answer = () => names;

            public Limit(Func<IReadOnlyList<string>?> answer) => _answer = answer;

            public string ProviderId => "limit";

            public IReadOnlyList<string>? LaunchableFrom(string site, string editorFacility) => _answer();
        }

        [Fact]
        public void ASiteNothingLimitsHasNoList()
        {
            Assert.Null(LaunchSiteStanding.LaunchableAt("LaunchPad", "VAB", null));
            Assert.Null(LaunchSiteStanding.LaunchableAt("LaunchPad", "VAB", new object?[]
            {
                new Limit(() => null),
                new Limit(() => throw new InvalidOperationException()),
            }));
        }

        [Fact]
        public void ALimitedSiteNamesOnlyWhatEveryLimitAllows()
        {
            Assert.Empty(LaunchSiteStanding.LaunchableAt("LaunchPad", "VAB", new object?[] { new Limit() })!);
            Assert.Equal(
                new object?[] { "Thor" },
                LaunchSiteStanding.LaunchableAt("LaunchPad", "VAB", new object?[]
                {
                    new Limit("Atlas", "Thor", "Thor"),
                    new Limit("Thor"),
                }));
        }

        [Fact]
        public void NoProviderIsNoAnswer()
        {
            Assert.Null(LaunchSiteStanding.Gather(null));
            Assert.Null(LaunchSiteStanding.Gather(new List<object?>()));
            Assert.Null(LaunchSiteStanding.NamesAt("LaunchPad", null));
        }

        [Fact]
        public void EachSiteNamesOnlyItsOwnVehicles()
        {
            var all = LaunchSiteStanding.Gather(new object?[]
            {
                new Provider(new LaunchSiteVehicle("LaunchPad", "Atlas"), new LaunchSiteVehicle("Runway", "X-15")),
                new Provider(new LaunchSiteVehicle("LaunchPad", "Thor")),
            });

            Assert.Equal(new object?[] { "Atlas", "Thor" }, LaunchSiteStanding.NamesAt("LaunchPad", all));
            Assert.Equal(new object?[] { "X-15" }, LaunchSiteStanding.NamesAt("Runway", all));
            Assert.Empty(LaunchSiteStanding.NamesAt("Woomera", all)!);
        }

        [Fact]
        public void SiteNamesMatchExactly()
        {
            var all = LaunchSiteStanding.Gather(new object?[] { new Provider(new LaunchSiteVehicle("LaunchPad2", "Atlas")) });

            Assert.Empty(LaunchSiteStanding.NamesAt("LaunchPad", all)!);
        }

        [Fact]
        public void AnUnnamedVehicleStillStandsThere()
        {
            var all = LaunchSiteStanding.Gather(new object?[] { new Provider(new LaunchSiteVehicle("LaunchPad", null)) });

            Assert.Equal(new object?[] { "" }, LaunchSiteStanding.NamesAt("LaunchPad", all));
        }

        [Fact]
        public void AProviderWithNoAnswerOrThatThrowsContributesNothing()
        {
            var silent = new Provider(() => null);
            var broken = new Provider(() => throw new InvalidOperationException("moved"));

            Assert.Null(LaunchSiteStanding.Gather(new object?[] { silent, broken }));

            var all = LaunchSiteStanding.Gather(new object?[] { broken, new Provider(new LaunchSiteVehicle("LaunchPad", "Atlas")) });
            Assert.Equal(new object?[] { "Atlas" }, LaunchSiteStanding.NamesAt("LaunchPad", all));
        }
    }
}
