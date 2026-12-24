# Validates CBOR items against rules of a CDDL file with the reference
# implementation: gem install cddl
#
#   ruby cddl-check.rb <file.cddl> < jobs.json > answers.json
#
# jobs.json is [{"rule": "hello", "cbor": "<hex>"}], and the answer a list of
# true and false in the same order.
require "cddl"
require "json"

source = File.read(ARGV[0], encoding: "UTF-8").sub(/^start = .*$/, "")
$stderr = File.open(File::NULL, "w")

parsers = Hash.new { |all, rule| all[rule] = CDDL::Parser.new("start = #{rule}\n#{source}").tap(&:rules) }
answers = JSON.parse($stdin.read).map do |job|
  item = CBOR.decode([job["cbor"]].pack("H*"))
  !!parsers[job["rule"]].validate(item, false)
end
puts JSON.generate(answers)
