using System;
using System.Collections.Generic;
using System.Linq;
using Sitrep.Host.Crash;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The game makes a vessel of every piece that breaks off a craft and types it by the
    /// parts it carries, so a piece with an antenna on it is a Relay and passes the debris
    /// filter. One crash is still one report, naming the craft.
    /// </summary>
    public class BrokenPiecesTests
    {
        private const string Craft = "c09eb297";

        private readonly VesselDeaths<CrashCapture, string> _deaths = new VesselDeaths<CrashCapture, string>(2.0);
        private readonly BrokenPieces<string> _pieces = new BrokenPieces<string>(sameCrashUt: 30.0, waitUt: 2.0);
        private readonly HashSet<string> _living = new HashSet<string> { Craft };

        private void Dies(string id, double ut, bool flown = false, string? crew = null, params long[] parts)
        {
            var capture = new CrashCapture { VesselId = id, VesselType = "Relay", Ut = ut, Flown = flown };
            if (crew != null)
            {
                capture.CrewAboard.Add(crew);
            }
            foreach (var part in parts)
            {
                capture.PartsLost.Add(new LostPart { PartId = part });
            }
            _deaths.Death(id, capture, ut);
            _living.Remove(id);
        }

        private List<JudgedDeath<string>> Tick(double ut) => _pieces.Judge(_deaths.Drain(ut), ut, _living.Contains);

        private static IEnumerable<string> Reported(IEnumerable<JudgedDeath<string>> judged) =>
            judged.Where(j => j.Fate == DeathFate.Reported).Select(j => j.Death.VesselId);

        [Fact]
        public void a_craft_that_hits_the_ground_and_breaks_into_relays_is_one_report()
        {
            // The game's own order: the collision is raised on the whole craft, then each piece is made and destroyed.
            Dies(Craft, 84241.04, flown: true);
            foreach (var piece in new[] { "7e943a86", "6ad27dc3", "46d5a11d" })
            {
                _pieces.Broke(Craft, piece, 84241.04);
                Dies(piece, 84241.04);
            }

            var judged = Tick(84241.06);

            Assert.Equal(new[] { Craft }, Reported(judged));
            Assert.All(judged.Where(j => j.Death.VesselId != Craft), j =>
            {
                Assert.Equal(DeathFate.CountedInCraft, j.Fate);
                Assert.Equal(Craft, j.CraftId);
            });
        }

        [Fact]
        public void pieces_destroyed_before_the_craft_in_the_same_tick_count_in_it()
        {
            _pieces.Broke(Craft, "arm", 100);
            Dies("arm", 100);
            Dies(Craft, 100);

            Assert.Equal(new[] { Craft }, Reported(Tick(100.02)));
        }

        [Fact]
        public void a_piece_that_tumbles_on_and_dies_seconds_later_counts_in_the_craft()
        {
            Dies(Craft, 100);
            _pieces.Broke(Craft, "arm", 100);
            Tick(100.02);

            Dies("arm", 112, flown: true);

            var judged = Assert.Single(Tick(112.02));
            Assert.Equal(DeathFate.CountedInCraft, judged.Fate);
            Assert.Equal(Craft, judged.CraftId);
        }

        [Fact]
        public void a_piece_of_a_piece_counts_in_the_craft()
        {
            Dies(Craft, 100);
            _pieces.Broke(Craft, "half", 100);
            _pieces.Broke("half", "tip", 100);
            Dies("tip", 100);

            var tip = Tick(100.02).Single(j => j.Death.VesselId == "tip");
            Assert.Equal(DeathFate.CountedInCraft, tip.Fate);
            Assert.Equal(Craft, tip.CraftId);
        }

        [Fact]
        public void a_piece_that_survives_is_not_reported()
        {
            Dies(Craft, 100);
            _pieces.Broke(Craft, "arm", 100);
            _living.Add("arm");

            Assert.Equal(new[] { Craft }, Tick(100.02).Select(j => j.Death.VesselId));
            Assert.Empty(Tick(200));
        }

        [Fact]
        public void a_piece_that_breaks_off_a_craft_still_flying_is_parts_lost()
        {
            _pieces.Broke(Craft, "arm", 100);
            Dies("arm", 101);

            Assert.Equal(DeathFate.PartsLost, Assert.Single(Tick(101.02)).Fate);
        }

        [Fact]
        public void wreckage_destroyed_minutes_after_the_crash_is_not_a_second_crash()
        {
            Dies(Craft, 100);
            _pieces.Broke(Craft, "arm", 100);
            Tick(100.02);

            Dies("arm", 700);

            Assert.Equal(DeathFate.PartsLost, Assert.Single(Tick(700.02)).Fate);
        }

        [Fact]
        public void a_craft_released_before_the_crash_gives_its_own_report()
        {
            Dies(Craft, 100);
            Dies("satellite", 100);

            Assert.Equal(new[] { Craft, "satellite" }, Reported(Tick(100.02)));
        }

        [Fact]
        public void a_stage_that_was_dropped_and_crashes_minutes_later_gives_its_own_report()
        {
            Dies("stage", 400);

            Assert.Equal(new[] { "stage" }, Reported(Tick(400.02)));
        }

        [Fact]
        public void a_craft_released_from_a_broken_piece_gives_its_own_report()
        {
            _pieces.Broke(Craft, "half", 100);
            Dies("satellite", 100);

            Assert.Equal(new[] { "satellite" }, Reported(Tick(100.02)));
        }

        [Fact]
        public void a_piece_flown_on_long_after_the_crash_gives_its_own_report()
        {
            Dies(Craft, 100);
            _pieces.Broke(Craft, "half", 100);
            Tick(100.02);

            Dies("half", 700, flown: true);

            Assert.Equal(new[] { "half" }, Reported(Tick(700.02)));
        }

        [Fact]
        public void a_crewed_piece_waits_for_its_craft_and_counts_in_it()
        {
            _pieces.Broke(Craft, "pod", 100);
            Dies("pod", 100, crew: "Jebediah Kerman");
            Assert.Empty(Tick(100.02));

            Dies(Craft, 101);

            Assert.Equal(new[] { Craft }, Reported(Tick(101.02)));
        }

        [Fact]
        public void a_crewed_piece_lost_from_a_craft_that_flies_on_gives_its_own_report_once()
        {
            _pieces.Broke(Craft, "pod", 100);
            Dies("pod", 100, crew: "Jebediah Kerman");
            Assert.Empty(Tick(100.02));

            Assert.Equal(new[] { "pod" }, Reported(Tick(102.5)));
            Assert.Empty(Tick(103));
        }

        [Fact]
        public void a_piece_whose_craft_is_gone_unreported_gives_its_own_report()
        {
            _pieces.Broke(Craft, "body", 100);
            _living.Remove(Craft);
            Dies("body", 105);

            Assert.Equal(new[] { "body" }, Reported(Tick(105.02)));
        }

        [Fact]
        public void a_revert_forgets_the_crash_and_the_waiting_death()
        {
            _pieces.Broke(Craft, "early", 40);
            Dies(Craft, 100);
            _pieces.Broke(Craft, "pod", 100);
            Tick(100.02);
            Tick(50);
            _living.Add(Craft);

            _pieces.Broke(Craft, "pod2", 60);
            Dies("pod2", 60, crew: "Jebediah Kerman");
            Assert.Empty(Tick(60.02));
            Assert.Empty(Tick(50));
            Dies("early", 55);

            Assert.Equal(DeathFate.PartsLost, Assert.Single(Tick(55.02)).Fate);
        }

        [Fact]
        public void a_craft_takes_in_the_parts_and_crew_of_its_piece()
        {
            var craft = new CrashCapture { VesselId = Craft };
            craft.PartsLost.Add(new LostPart { PartId = 1 });
            var piece = new CrashCapture { VesselId = "pod" };
            piece.PartsLost.Add(new LostPart { PartId = 1 });
            piece.PartsLost.Add(new LostPart { PartId = 2 });
            piece.CrewAboard.Add("Jebediah Kerman");
            piece.NoteKilled("Jebediah Kerman", "Jebediah Kerman was killed.");

            Assert.True(craft.TakeIn(piece));
            Assert.Equal(new long[] { 1, 2 }, craft.PartsLost.Select(p => p.PartId));
            Assert.Equal(new[] { "Jebediah Kerman" }, craft.CrewAboard);
            Assert.Equal(new[] { "Jebediah Kerman" }, craft.KerbalsKilled);
            Assert.Equal(new[] { "Jebediah Kerman was killed." }, craft.Events);

            Assert.False(craft.TakeIn(piece));
        }
    }
}
