using System.Collections.Generic;
using System.Linq;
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
