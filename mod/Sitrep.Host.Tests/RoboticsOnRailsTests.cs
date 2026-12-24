using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The servos of a craft on rails, which the game holds only as they were saved: what only a
    /// running servo has stays as last read while the craft was loaded.
    /// </summary>
    public class RoboticsOnRailsTests
    {
        private const string CraftA = "11111111-2222-3333-4444-555555555555";
        private const string CraftB = "66666666-7777-8888-9999-000000000000";

        private static Dictionary<string, object?> Rotor(string? partId, double limit, string? motor = null, double? rpm = null, double? output = null) =>
            new Dictionary<string, object?>
            {
                ["partId"] = partId,
                ["type"] = "rotor",
                ["rpmLimit"] = limit,
                ["motorState"] = motor,
                ["currentRPM"] = rpm,
                ["normalizedOutput"] = output,
            };

        private static KspSnapshot Craft(double ut, bool saved, string id, params Dictionary<string, object?>[] servos)
        {
            var parts = new Dictionary<string, object?> { ["robotics"] = servos.Length == 0 ? null : servos.Cast<object?>().ToList() };
            if (saved)
            {
                parts[LoadedRowsHold.FromSaveKey] = true;
            }
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = id } },
                    ["parts"] = parts,
                },
            };
        }

        private static KspSnapshot Flown(double ut, string id = CraftA, double rpm = 120) => Craft(ut, false, id, Rotor("1", 460, "Moving", rpm, 0.4));

        private static KspSnapshot Saved(double ut, string id = CraftA) => Craft(ut, true, id, Rotor("1", 300));

        private static List<IDictionary<string, object?>> Servos(LoadedRowsHold hold, KspSnapshot snapshot) =>
            ((IEnumerable<object?>)BreakingGroundViewProvider.BuildRobotics(hold.Fill(snapshot))!).Cast<IDictionary<string, object?>>().ToList();

        private static LoadedRowsHold Hold() => BreakingGroundViewProvider.ServoFiguresHold();

        [Fact]
        public void ARotorKeepsItsMotorStateSpeedAndOutputAndTakesTheRestFromTheSave()
        {
            var hold = Hold();
            hold.Fill(Flown(100));
            var rotor = Servos(hold, Saved(130)).Single();

            Assert.Equal("Moving", rotor["motorState"]);
            Assert.Equal(120.0, rotor["currentRPM"]);
            Assert.Equal(0.4, rotor["normalizedOutput"]);
            Assert.Equal(300.0, rotor["rpmLimit"]);
        }

        [Fact]
        public void ACraftNeverLoadedHasNone()
        {
            var hold = Hold();
            hold.Fill(Flown(100, CraftB));
            var rotor = Servos(hold, Saved(130)).Single();

            Assert.Null(rotor["motorState"]);
            Assert.Null(rotor["currentRPM"]);
            Assert.Null(rotor["normalizedOutput"]);
        }

        [Fact]
        public void APartNoLongerThereTakesItsFiguresWithIt()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Rotor("1", 460, "Moving", 120, 0.4), Rotor("2", 460, "Idle", 7, 0.1)));
            var rotor = Servos(hold, Craft(130, true, CraftA, Rotor("2", 460))).Single();

            Assert.Equal("2", rotor["partId"]);
            Assert.Equal(7.0, rotor["currentRPM"]);
        }

        [Fact]
        public void APartGoneWhileTheCraftWasStillLoadedLeavesNothingForAnotherToTake()
        {
            var hold = Hold();
            hold.Fill(Flown(100));
            hold.Fill(Craft(101, false, CraftA));

            Assert.Null(Servos(hold, Saved(130)).Single()["currentRPM"]);
        }

        [Fact]
        public void TwoServosOfOnePartEachKeepTheirOwn()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Rotor("1", 460, "Moving", 120, 0.4), Rotor("1", 460, "Idle", 7, 0.1)));

            Assert.Equal(new object?[] { 120.0, 7.0 }, Servos(hold, Craft(130, true, CraftA, Rotor("1", 460), Rotor("1", 460))).Select(s => s["currentRPM"]));
        }

        [Fact]
        public void AServoWithNoPartIdIsNotTakenForAnother()
        {
            var hold = Hold();
            hold.Fill(Craft(100, false, CraftA, Rotor(null, 460, "Moving", 120, 0.4)));

            Assert.Null(Servos(hold, Craft(130, true, CraftA, Rotor(null, 460))).Single()["currentRPM"]);
        }

        [Fact]
        public void TheReadingHandedInIsLeftAsItWas()
        {
            var hold = Hold();
            hold.Fill(Flown(100));
            var saved = Saved(130);
            Assert.Equal(120.0, Servos(hold, saved).Single()["currentRPM"]);

            Assert.Null(Servos(Hold(), saved).Single()["currentRPM"]);
        }

        [Fact]
        public void AReadingOfALoadedCraftIsNeverFilledIn()
        {
            var hold = Hold();
            hold.Fill(Flown(100));

            Assert.Null(Servos(hold, Craft(101, false, CraftA, Rotor("1", 460))).Single()["currentRPM"]);
        }

        [Fact]
        public void ALoadOfAnotherGameLeavesNone()
        {
            var hold = Hold();
            hold.Fill(Flown(100));
            hold.DropReadAfter(double.NegativeInfinity);

            Assert.Null(Servos(hold, Saved(130)).Single()["currentRPM"]);
        }

        [Fact]
        public void AClockPutBackALittleLeavesWhatWasReadBeforeIt()
        {
            var hold = Hold();
            for (var ut = 0.0; ut <= 105.0; ut += 1.0)
            {
                hold.Fill(Flown(ut, rpm: ut <= 100.0 ? 120 : 900));
            }
            hold.DropReadAfter(100.0);

            Assert.Equal(120.0, Servos(hold, Saved(101)).Single()["currentRPM"]);
        }

        [Fact]
        public void ACraftThatLeftTheGameIsForgotten()
        {
            var hold = Hold();
            hold.Fill(Flown(100));
            hold.Forget(CraftA);

            Assert.Null(Servos(hold, Saved(130)).Single()["currentRPM"]);
        }
    }
}
