{#
  The Monday that starts a date's week (weeks run Monday to Sunday, card P5). Counts days from
  1900-01-01, a Monday, so it doesn't depend on the server's DATEFIRST setting.
#}
{% macro week_start(date_column) -%}
  dateadd(day, -(((datediff(day, cast('1900-01-01' as date), {{ date_column }}) % 7) + 7) % 7), cast({{ date_column }} as date))
{%- endmacro %}
