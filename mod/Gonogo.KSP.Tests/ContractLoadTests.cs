using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    public class ContractLoadTests
    {
        [Fact]
        public void a_contract_system_whose_load_has_not_run_has_not_finished() =>
            Assert.False(ContractLoad.Finished(loaded: false, version: "-1"));

        [Fact]
        public void a_new_career_with_no_contracts_saved_has_finished_though_the_game_never_says_loaded() =>
            Assert.True(ContractLoad.Finished(loaded: false, version: "1.12.5"));

        [Fact]
        public void the_games_own_loaded_flag_is_enough() =>
            Assert.True(ContractLoad.Finished(loaded: true, version: null));

        [Fact]
        public void a_version_that_cannot_be_read_leaves_the_loaded_flag_to_decide() =>
            Assert.False(ContractLoad.Finished(loaded: false, version: null));
    }
}
