using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.Tests.Comms
{
    public class HomeNewsTests
    {
        private const string Craft = "craft";

        private static readonly Dictionary<string, string> Nobody = new Dictionary<string, string>();
        private static readonly Dictionary<string, string> Aboard = new Dictionary<string, string> { ["Jeb"] = Craft };

        private readonly HomeNews _news = new HomeNews();
        private HomeCraftView _view = Heard(99);

        private HomeReach Reach => new HomeReach(_ => null, _ => _view, delayed: true);

        [Fact]
        public void ADeathAboardAFarCraftIsNotOnTheRosterOrTheCrewCountUntilHeard()
        {
            Roster(100, Aboard, Kerbal("Jeb", 1));
            var roster = Roster(200, Nobody, Kerbal("Jeb", 2));

            Assert.Equal(1, Ordinal(roster));
            Assert.Equal(1, _news.ActiveCrew(0));

            _view = Heard(200);
            Assert.Equal(2, Ordinal(Roster(300, Nobody, Kerbal("Jeb", 2))));
            Assert.Equal(0, _news.ActiveCrew(0));
        }

        [Fact]
        public void ALaunchIsOnTheRosterAtOnce()
        {
            Roster(100, Nobody, Kerbal("Jeb", 0));
            Assert.Equal(1, Ordinal(Roster(200, Aboard, Kerbal("Jeb", 1))));
        }

        [Fact]
        public void ARecoveryIsOnTheRosterAtOnce()
        {
            Roster(100, Aboard, Kerbal("Jeb", 1));
            _news.Recovered(Craft);
            Assert.Equal(0, Ordinal(Roster(200, Nobody, Kerbal("Jeb", 0))));
        }

        [Fact]
        public void ScienceSentByAFarCraftWaitsForHomeToHearIt()
        {
            Science(100, null, Subject("a", 1));
            _news.ScienceFrom("a", Craft);
            Assert.Equal(1.0, Science(200, null, Subject("a", 5)).Single()["science"]);
            _view = Heard(200);
            Assert.Equal(5.0, Science(300, null, Subject("a", 5)).Single()["science"]);
        }

        [Fact]
        public void ASubjectAFarCraftCollectsIsNotListedUntilHeard()
        {
            Science(100, Craft);
            Assert.Empty(Science(200, Craft, Subject("a", 0)));
            _view = Heard(200);
            Assert.Single(Science(300, Craft, Subject("a", 0)));
        }

        [Fact]
        public void MissionProgressMadeByTheFlownCraftWaitsForHomeToHearIt()
        {
            Mission(100, "start");
            Assert.Equal("start", Mission(200, "landed"));
            _view = Heard(200);
            Assert.Equal("landed", Mission(300, "landed"));
        }

        [Fact]
        public void WithSignalDelayOffNothingIsHeld()
        {
            Roster(100, Aboard, Kerbal("Jeb", 1));
            var roster = _news.CrewRoster(List(Kerbal("Jeb", 2)), Nobody, 200, new HomeReach(_ => null, _ => _view, delayed: false));
            Assert.Equal(2, Ordinal(roster));
        }

        [Fact]
        public void WhatIsHeldSurvivesASaveAndLoad()
        {
            Roster(100, Aboard, Kerbal("Jeb", 1));
            Roster(200, Nobody, Kerbal("Jeb", 2));

            var loaded = new HomeNews();
            loaded.Load(_news.Save());

            var roster = loaded.CrewRoster(List(Kerbal("Jeb", 2)), Nobody, 210, Reach);
            Assert.Equal(1, Ordinal(roster));
        }

        [Fact]
        public void ARowOfAnUplinksListChangedByAFarCraftWaitsForHomeToHearIt()
        {
            Listed(100, Row("Jeb", Craft, "retires 1970"));
            Assert.Equal("retires 1970", Listed(200, Row("Jeb", null, "none")).Single());

            _view = Heard(200);
            Assert.Equal("none", Listed(300, Row("Jeb", null, "none")).Single());
        }

        [Fact]
        public void ARowOfAnUplinksListThatAFarCraftRemovesStaysUntilHeard()
        {
            Listed(100, Row("Jeb", Craft, "retires 1970"));
            Assert.Single(Listed(200));
            Assert.Single(Listed(250));

            _view = Heard(200);
            Assert.Empty(Listed(300));
        }

        [Fact]
        public void ANewRowOfAnUplinksListIsNewsOfTheCraftItNames()
        {
            Listed(100);
            Assert.Equal(new[] { "at home" }, Listed(200, Row("a", Craft, "engine failed"), Row("b", null, "at home")));

            _view = Heard(200);
            Assert.Equal(2, Listed(300, Row("a", Craft, "engine failed"), Row("b", null, "at home")).Count);
        }

        [Fact]
        public void ARowOfAnUplinksListThatBoardsACraftChangesAtOnce()
        {
            Listed(100, Row("Jeb", null, "in training"));
            Assert.Equal("flying", Listed(200, Row("Jeb", Craft, "flying")).Single());
        }

        [Fact]
        public void ARecoveryReleasesAnUplinksList()
        {
            Listed(100, Row("Jeb", Craft, "flying"));
            _news.Recovered(Craft);
            Assert.Equal("home", Listed(200, Row("Jeb", null, "home")).Single());
        }

        [Fact]
        public void AnUplinksListsAreKeptApart()
        {
            Listed(100, Row("Jeb", Craft, "flying"));
            Assert.Single(_news.List("another", new[] { Row("Jeb", null, "x") }, 100, Reach));
            Assert.Equal("flying", Listed(200, Row("Jeb", null, "dead")).Single());
        }

        [Fact]
        public void WhatIsHeldOfAnUplinksListSurvivesASaveAndLoad()
        {
            Listed(100, Row("Jeb", Craft, "flying"));
            Listed(200, Row("Jeb", null, "dead"));

            var loaded = new HomeNews();
            loaded.Load(_news.Save());

            Assert.Equal("flying", loaded.List("list", new[] { Row("Jeb", null, "dead") }, 210, Reach).Single()["value"]);
            _view = Heard(200);
            Assert.Equal("dead", loaded.List("list", new[] { Row("Jeb", null, "dead") }, 300, Reach).Single()["value"]);
        }

        [Fact]
        public void AnUplinksListThatCannotBeSavedCostsNoOtherListItsPlace()
        {
            Roster(100, Aboard, Kerbal("Jeb", 1));
            Roster(200, Nobody, Kerbal("Jeb", 2));
            Listed(100, Row("a", Craft, 1));
            Listed(200, Row("a", Craft, new Uri("https://example.invalid")));

            var leftOut = new List<string>();
            var loaded = new HomeNews();
            loaded.Load(_news.Save(leftOut.Add));

            Assert.Equal(new[] { "list" }, leftOut);
            Assert.Equal(1, Ordinal(loaded.CrewRoster(List(Kerbal("Jeb", 2)), Nobody, 210, Reach)));
        }

        [Fact]
        public void TwoRowsWithOneKeyAreRefused() =>
            Assert.Throws<ArgumentException>(() => Listed(100, Row("a", null, 1), Row("a", null, 2)));

        private static HomeNewsRow Row(string key, string? craft, object value) =>
            new HomeNewsRow(key, craft, new Dictionary<string, object?> { ["value"] = value });

        private List<object?> Listed(double ut, params HomeNewsRow[] rows) =>
            _news.List("list", rows, ut, Reach).Select(row => row["value"]).ToList();

        private static HomeCraftView Heard(double lastContactUt) =>
            new HomeCraftView(CentreContactState.InContact, lastContactUt, HomeVerdictState.Nominal, 0);

        private static Dictionary<string, object?> Kerbal(string name, int ordinal) =>
            new Dictionary<string, object?> { ["name"] = name, ["rosterStatusOrdinal"] = ordinal };

        private static Dictionary<string, object?> Subject(string id, double science) =>
            new Dictionary<string, object?> { ["subjectId"] = id, ["science"] = science };

        private static List<object?> List(params Dictionary<string, object?>[] rows) => rows.Cast<object?>().ToList();

        private static int Ordinal(List<object?> roster) =>
            (int)((Dictionary<string, object?>)roster.Single()!)["rosterStatusOrdinal"]!;

        private List<object?> Roster(double ut, Dictionary<string, string> aboard, params Dictionary<string, object?>[] rows) =>
            _news.CrewRoster(List(rows), aboard, ut, Reach);

        private List<Dictionary<string, object?>> Science(double ut, string? flown, params Dictionary<string, object?>[] rows) =>
            _news.ScienceArchive(List(rows), flown, ut, Reach).Cast<Dictionary<string, object?>>().ToList();

        private string? Mission(double ut, string phase) =>
            (string?)_news.Mission(new Dictionary<string, object?> { ["phase"] = phase }, Craft, ut, Reach)!["phase"];
    }
}
